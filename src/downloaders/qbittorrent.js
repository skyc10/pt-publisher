import { HttpError } from '../core/errors.js';
import { request as defaultRequest } from '../core/http.js';
import { redact } from '../core/redact.js';

/**
 * qBittorrent WebUI API 客户端（4.5 / 4.6 通用）。
 *
 * 只覆盖发种链路：登录、版本、加种、查种、tracker、删种。
 * 所有 POST 都显式 `retryOnPost: false`：加种重试会造成重复任务。
 */
export class QBittorrent {
  constructor({
    baseUrl,
    username = 'admin',
    password,
    referer,
    request = defaultRequest,
    timeoutMs = 30_000,
    logger,
  }) {
    this.baseUrl = String(baseUrl ?? '').replace(/\/+$/, '');
    this.username = username;
    this.password = password;
    this.referer = referer ?? this.baseUrl;
    this.request = request;
    this.timeoutMs = timeoutMs;
    this.logger = logger;
    this.cookie = undefined;
  }

  get ready() {
    return Boolean(this.baseUrl && this.password);
  }

  headers() {
    return { Cookie: this.cookie, Referer: this.referer };
  }

  async login() {
    const response = await this.request(`${this.baseUrl}/api/v2/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: this.referer },
      body: new URLSearchParams({ username: this.username, password: this.password }),
      timeoutMs: this.timeoutMs,
      retryOnPost: false,
      logger: this.logger,
    });
    if (response.text.trim() !== 'Ok.') {
      throw new HttpError(`qB 登录失败（检查用户名/密码）：${redact(response.text.trim() || `HTTP ${response.status}`)}`, {
        status: response.status,
        body: redact(response.text.slice(0, 200)),
        url: response.url,
      });
    }
    const setCookie = response.headers?.getSetCookie?.() ?? [];
    const sid = setCookie.map((item) => item.split(';')[0]).find((item) => item.startsWith('SID='));
    if (!sid) throw new HttpError('qB 登录成功但没有拿到 SID cookie');
    this.cookie = sid;
    return this;
  }

  async ensureLogin() {
    if (!this.cookie) await this.login();
    return this;
  }

  async version() {
    await this.ensureLogin();
    const response = await this.request(`${this.baseUrl}/api/v2/app/version`, {
      headers: this.headers(),
      timeoutMs: this.timeoutMs,
      logger: this.logger,
    });
    if (response.status !== 200) {
      throw new HttpError(`qB 版本读取失败：HTTP ${response.status}`, { status: response.status });
    }
    return response.text.trim();
  }

  async addTorrent({
    buffer,
    filename = 'torrent.torrent',
    savepath,
    category,
    skipChecking = true,
    paused = false,
  }) {
    await this.ensureLogin();
    const form = new FormData();
    form.append('torrents', new Blob([buffer], { type: 'application/x-bittorrent' }), filename);
    if (savepath) form.append('savepath', savepath);
    if (category) form.append('category', category);
    form.append('skip_checking', skipChecking ? 'true' : 'false');
    form.append('paused', paused ? 'true' : 'false');
    form.append('autoTMM', 'false');

    const response = await this.request(`${this.baseUrl}/api/v2/torrents/add`, {
      method: 'POST',
      headers: this.headers(),
      body: form,
      timeoutMs: 120_000,
      retryOnPost: false,
      logger: this.logger,
    });
    if (response.status !== 200) {
      throw new HttpError(`qB 加种失败：HTTP ${response.status} ${redact(response.text.slice(0, 200))}`, {
        status: response.status,
      });
    }
    const body = response.text.trim();
    if (body && body !== 'Ok.') {
      throw new HttpError(`qB 加种失败：${redact(body.slice(0, 200))}`, { status: response.status });
    }
    return true;
  }

  async info(hashes) {
    await this.ensureLogin();
    const query = hashes ? `?hashes=${encodeURIComponent(hashes)}` : '';
    const response = await this.request(`${this.baseUrl}/api/v2/torrents/info${query}`, {
      headers: this.headers(),
      timeoutMs: this.timeoutMs,
      logger: this.logger,
    });
    return response.json ?? [];
  }

  async byHash(hash) {
    const list = await this.info(hash);
    return list[0];
  }

  async trackers(hash) {
    await this.ensureLogin();
    const response = await this.request(
      `${this.baseUrl}/api/v2/torrents/trackers?hash=${encodeURIComponent(hash)}`,
      { headers: this.headers(), timeoutMs: this.timeoutMs, logger: this.logger },
    );
    return response.json ?? [];
  }

  async deleteTorrent(hash, deleteFiles = false) {
    await this.ensureLogin();
    const response = await this.request(`${this.baseUrl}/api/v2/torrents/delete`, {
      method: 'POST',
      headers: { ...this.headers(), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ hashes: hash, deleteFiles: deleteFiles ? 'true' : 'false' }),
      timeoutMs: this.timeoutMs,
      retryOnPost: false,
      logger: this.logger,
    });
    return response.status === 200;
  }

  /**
   * 等种子进入做种状态。
   *
   * skip_checking 加种后，qB 可能头一两秒报 stalledUP + progress=1，
   * 随后才转 missingFiles，所以第一次看到 100% 后要再等一个 settle 窗口。
   */
  async waitForSeeding(hash, { timeoutMs = 30_000, intervalMs = 1_500, settleMs = 3_000 } = {}) {
    const deadline = Date.now() + timeoutMs;
    let last;
    let firstSeen = 0;
    const seedingStates = ['uploading', 'stalledUP', 'queuedUP', 'forcedUP'];
    const brokenStates = ['missingFiles', 'error'];

    while (Date.now() < deadline) {
      last = await this.byHash(hash);
      if (last) {
        if (brokenStates.includes(last.state)) {
          return { ok: false, torrent: last, reason: `state=${last.state}` };
        }
        if (last.progress >= 0.999 && seedingStates.includes(last.state)) {
          if (firstSeen === 0) {
            firstSeen = Date.now();
          } else if (Date.now() - firstSeen >= settleMs) {
            const trackers = await this.trackers(hash).catch(() => []);
            return { ok: true, torrent: last, trackers };
          }
        } else {
          firstSeen = 0;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
    return {
      ok: false,
      torrent: last,
      reason: last ? `progress=${last.progress} state=${last.state}` : '种子未出现在 qB 中',
    };
  }
}
