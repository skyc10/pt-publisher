import { readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { HttpError, PtError } from '../core/errors.js';
import { request as defaultRequest } from '../core/http.js';
import { redact } from '../core/redact.js';

const MIME = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

/** 兰空图床 v2：POST /api/v1/upload，Bearer token，multipart `file`。 */
export class LskyImageHost {
  constructor({ baseUrl, token, request = defaultRequest, timeoutMs = 120_000, logger }) {
    this.baseUrl = String(baseUrl ?? '').replace(/\/+$/, '');
    this.token = token;
    this.request = request;
    this.timeoutMs = timeoutMs;
    this.logger = logger;
  }

  async upload(path) {
    if (!this.token) throw new PtError('图床缺少 token', { code: 'E_IMAGEHOST', exitCode: 2 });
    const buffer = await readFile(path);
    const name = basename(path);
    const type = MIME[extname(name).toLowerCase()] ?? 'application/octet-stream';
    const form = new FormData();
    form.append('file', new Blob([buffer], { type }), name);

    const response = await this.request(`${this.baseUrl}/api/v1/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/json' },
      body: form,
      timeoutMs: this.timeoutMs,
      retryOnPost: false,
      logger: this.logger,
    });
    const body = response.json;
    if (!body?.status || !body?.data?.links?.url) {
      throw new HttpError(`图床上传失败：HTTP ${response.status} ${redact(body?.message ?? response.text.slice(0, 200))}`, {
        status: response.status,
        body: redact(response.text.slice(0, 300)),
      });
    }
    return {
      url: body.data.links.url,
      bbcode: body.data.links.bbcode,
      key: body.data.key,
      bytes: buffer.length,
    };
  }
}

export function createImageHost({ config, token, request, logger }) {
  if (!config || config.type === 'none') return { type: 'none' };
  if (config.type === 'lsky') {
    return new LskyImageHost({ baseUrl: config.baseUrl, token, request, logger });
  }
  throw new PtError(`暂不支持的图床类型：${config.type}`, { code: 'E_IMAGEHOST', exitCode: 2 });
}
