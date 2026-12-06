import { randomUUID } from 'node:crypto';
import { HttpError, PtError } from '../core/errors.js';
import { redact } from '../core/redact.js';
import { formatSize, publicTorrent } from '../core/torrent.js';
import { readTorrentInput, stripTrailingSlash } from './util.js';

const BROWSER_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';

/** 只保留会话真正需要的状态字段，避免把 20 KB 原始 body 灌进上下文。 */
export function projectStatus(body = {}) {
  const out = {
    id: body.id != null ? String(body.id) : undefined,
    status: body.status,
    seeders: body.seeders,
    leechers: body.leechers,
    sizeBytes: body.size_bytes,
    releaseName: body.release_name,
    publishedAt: body.published_at ?? null,
    submittedAt: body.submitted_at ?? null,
    moderationReason: body.moderation_reason ?? null,
    downloadAllowed: body.download_allowed,
  };
  return Object.fromEntries(Object.entries(out).filter(([, value]) => value !== undefined));
}

export function buildMetadata(meta = {}, revision = 1) {
  const body = {
    expected_revision: revision,
    release_name: meta.releaseName,
    subtitle: meta.subtitle ?? '',
    description: meta.description ?? '',
    media_info: meta.mediaInfo ?? '',
    release_group: meta.releaseGroup ?? '',
    source: meta.source ?? '',
    resolution: meta.resolution ?? '',
    video_codec: meta.videoCodec ?? '',
    hdr: meta.hdr ?? '',
    audio: meta.audio ?? [],
    subtitles: meta.subtitles ?? [],
    screenshots: meta.screenshots ?? [],
  };
  if (meta.releaseScope) body.release_scope = meta.releaseScope;
  return body;
}

function joinEndpoint(base, template) {
  if (/^https?:\/\//i.test(template)) return template;
  return `${stripTrailingSlash(base)}${template.startsWith('/') ? '' : '/'}${template}`;
}

function authHeaders(ctx, extra = {}) {
  const auth = ctx.profile.auth ?? {};
  const header = auth.header ?? 'X-API-Key';
  const scheme = auth.scheme ? `${auth.scheme} ` : '';
  return { Accept: 'application/json', [header]: `${scheme}${ctx.apiKey}`, ...extra };
}

function requireApiKey(ctx) {
  if (!ctx.apiKey) {
    throw new PtError(`缺少站点 API Key（auth.secret=${ctx.profile.auth?.secret ?? '未配置'}）`, {
      code: 'E_SECRET',
      exitCode: 2,
    });
  }
}

export function createReelCore(profile, siteConfig = {}) {
  const adapter = {
    id: siteConfig.id ?? profile.id,
    driver: 'reelcore',
    capabilities: profile.capabilities,
    profile,
    site: siteConfig,

    prepareContext(ctx) {
      ctx.apiBaseUrl = stripTrailingSlash(ctx.profile.apiBaseUrl ?? ctx.profile.baseUrl);
      return ctx;
    },

    /** doctor 用：只发一个轻量只读 GET，验证 API Key 与 API 域名。 */
    async probe(ctx) {
      requireApiKey(ctx);
      const template = ctx.profile.endpoints.media ?? '/api/v1/media?q={q}';
      const url = joinEndpoint(ctx.apiBaseUrl, template.replace('{q}', 'test'));
      const response = await ctx.request(url, {
        headers: authHeaders(ctx),
        timeoutMs: 8000,
        retries: 0,
        logger: ctx.logger,
      });
      if (response.status === 200) return { ok: true, status: 200, detail: 'HTTP 200' };
      if (response.status === 403) {
        return { ok: false, status: 403, detail: 'API Key 可能缺少 read scope' };
      }
      return { ok: false, status: response.status, detail: `HTTP ${response.status}` };
    },

    async plan(input, ctx) {
      const meta = input.meta ?? {};
      const missing = [];
      const warnings = [];
      let torrentInput;
      if (input.torrentPath || input.torrentBuffer) {
        try {
          torrentInput = await readTorrentInput(input);
        } catch (err) {
          missing.push(`torrent 解析失败：${err.message}`);
        }
      } else {
        missing.push('torrent（.torrent 文件路径或 Buffer）');
      }

      if (!meta.mediaId) missing.push('meta.mediaId（站内作品 id）');
      if (!meta.releaseName) missing.push('meta.releaseName');
      if (!meta.mediaInfo) missing.push('meta.mediaInfo');
      if (!Array.isArray(meta.screenshots) || meta.screenshots.length < 3) {
        missing.push('meta.screenshots（至少 3 个 URL）');
      }

      for (const [field, allowed] of Object.entries(profile.enums ?? {})) {
        if (!Array.isArray(allowed) || allowed.length === 0) continue;
        if (field === 'subtitles') {
          for (const value of meta.subtitles ?? []) {
            if (!allowed.includes(value)) warnings.push(`subtitles 含未知值 "${value}"（允许：${allowed.join(' / ')}）`);
          }
        } else if (meta[field] && !allowed.includes(meta[field])) {
          warnings.push(`${field} 不在已知枚举："${meta[field]}"`);
        }
      }

      const mediaInfoLines = String(meta.mediaInfo ?? '').split('\n');
      if (meta.mediaInfo && mediaInfoLines.length > 5) {
        warnings.push(`mediaInfo 共 ${mediaInfoLines.length} 行，plan 只显示前 5 行；完整内容会在 submit 时原样发送`);
      }

      const steps = torrentInput
        ? [
            {
              name: 'create',
              method: 'POST',
              path: profile.endpoints.create,
              headers: { 'Content-Type': 'application/x-bittorrent', [profile.auth?.header ?? 'X-API-Key']: '***' },
              body: { kind: 'binary-file', bytes: torrentInput.buffer.length },
            },
            {
              name: 'metadata',
              method: 'PUT',
              path: profile.endpoints.metadata.replace('{id}', '{create.id}'),
              json: buildMetadata(meta, 1),
            },
            {
              name: 'submit',
              method: 'POST',
              path: profile.endpoints.submit.replace('{id}', '{create.id}'),
              headers: { 'Idempotency-Key': input.idempotencyKey ?? '<uuid>' },
              json: { media_id: meta.mediaId, expected_revision: 2 },
            },
          ]
        : [];

      return {
        site: ctx.siteId,
        driver: 'reelcore',
        baseUrl: ctx.baseUrl,
        torrent: publicTorrent(torrentInput?.torrent),
        torrentSize: torrentInput ? formatSize(torrentInput.buffer.length) : null,
        meta: {
          ...meta,
          mediaInfo: meta.mediaInfo
            ? `${mediaInfoLines.slice(0, 5).join('\n')}${mediaInfoLines.length > 5 ? `\n…（共 ${mediaInfoLines.length} 行）` : ''}`
            : null,
        },
        missing,
        warnings,
        steps,
      };
    },

    async submit(input, ctx) {
      requireApiKey(ctx);
      const torrentInput = await readTorrentInput(input);
      if (!torrentInput) throw new PtError('缺少 .torrent 路径或 Buffer', { code: 'E_INPUT', exitCode: 2 });
      const meta = input.meta ?? {};
      const steps = [];

      let response = await ctx.request(joinEndpoint(ctx.baseUrl, profile.endpoints.create), {
        method: 'POST',
        headers: authHeaders(ctx, { 'Content-Type': 'application/x-bittorrent' }),
        body: torrentInput.buffer,
        timeoutMs: 120_000,
        retryOnPost: false,
        logger: ctx.logger,
      });
      if (response.status !== 200 && response.status !== 201) {
        throw new HttpError(`ReelCore create 失败：HTTP ${response.status}`, {
          status: response.status,
          body: response.text.slice(0, 300),
          url: response.url,
        });
      }
      const created = response.json ?? {};
      if (!created.id) throw new HttpError('ReelCore create 未返回 id', { body: response.text.slice(0, 300) });
      steps.push({ name: 'create', status: response.status, id: created.id, revision: created.revision });

      response = await ctx.request(joinEndpoint(ctx.baseUrl, profile.endpoints.metadata.replace('{id}', created.id)), {
        method: 'PUT',
        headers: authHeaders(ctx, { 'Content-Type': 'application/json' }),
        body: JSON.stringify(buildMetadata(meta, created.revision ?? 1)),
        timeoutMs: 60_000,
        retryOnPost: false,
        logger: ctx.logger,
      });
      if (response.status < 200 || response.status >= 300) {
        throw new HttpError(`ReelCore metadata 失败：HTTP ${response.status}`, {
          status: response.status,
          body: response.text.slice(0, 300),
          url: response.url,
        });
      }
      const metadata = response.json ?? {};
      steps.push({ name: 'metadata', status: response.status, revision: metadata.revision });

      const idempotencyKey = input.idempotencyKey ?? randomUUID();
      response = await ctx.request(joinEndpoint(ctx.baseUrl, profile.endpoints.submit.replace('{id}', created.id)), {
        method: 'POST',
        headers: authHeaders(ctx, {
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
        }),
        body: JSON.stringify({ media_id: meta.mediaId, expected_revision: metadata.revision ?? 2 }),
        timeoutMs: 60_000,
        retryOnPost: false,
        logger: ctx.logger,
      });
      if (response.status < 200 || response.status >= 300) {
        throw new HttpError(`ReelCore submit 失败：HTTP ${response.status}`, {
          status: response.status,
          body: response.text.slice(0, 300),
          url: response.url,
        });
      }
      steps.push({ name: 'submit', status: response.status });

      return {
        ok: true,
        site: ctx.siteId,
        torrentId: String(created.id),
        url: `${stripTrailingSlash(ctx.baseUrl)}/torrents/${created.id}`,
        infoHash: torrentInput.torrent.infoHash,
        idempotencyKey,
        steps,
      };
    },

    async status(id, ctx) {
      requireApiKey(ctx);
      const response = await ctx.request(joinEndpoint(ctx.baseUrl, profile.endpoints.status.replace('{id}', id)), {
        headers: authHeaders(ctx),
        logger: ctx.logger,
      });
      return {
        status: response.status,
        body:
          response.status === 200
            ? projectStatus(response.json ?? {})
            : { error: redact(response.text.slice(0, 300)) },
      };
    },

    async describe(id, ctx) {
      requireApiKey(ctx);
      const response = await ctx.request(joinEndpoint(ctx.baseUrl, profile.endpoints.status.replace('{id}', id)), {
        headers: authHeaders(ctx),
        logger: ctx.logger,
      });
      if (response.status !== 200 || !response.json) {
        throw new HttpError(`ReelCore 读取种子 #${id} 失败：HTTP ${response.status}`, {
          status: response.status,
          url: response.url,
        });
      }
      const body = response.json;
      return {
        id: String(body.id ?? id),
        status: body.status,
        infoHash: body.info_hash,
        sourceInfoHash: body.source_info_hash,
        releaseName: body.release_name,
        sizeBytes: Number(body.size_bytes ?? 0),
        submittedAt: body.submitted_at,
        publishedAt: body.published_at ?? null,
      };
    },

    async findExisting(query, ctx) {
      requireApiKey(ctx);
      const keyword = String(query ?? '').trim();
      if (!keyword) return [];
      const response = await ctx.request(joinEndpoint(ctx.apiBaseUrl, profile.endpoints.search), {
        method: 'POST',
        headers: authHeaders(ctx, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ keyword, pageNumber: 1, pageSize: 20, mode: 'normal' }),
        timeoutMs: 30_000,
        retryOnPost: false,
        logger: ctx.logger,
      });
      if (response.status !== 200) {
        throw new HttpError(`ReelCore 搜索失败：HTTP ${response.status}`, { status: response.status });
      }
      if (String(response.json?.code ?? '') !== '0') {
        throw new HttpError(`ReelCore 搜索返回 code=${response.json?.code ?? 'unknown'}`, { status: 200 });
      }
      return (response.json?.data?.data ?? []).map((item) => ({
        id: String(item.id),
        title: String(item.name ?? ''),
        size: Number(item.size ?? 0) || undefined,
      }));
    },

    async downloadTorrent(id, ctx) {
      requireApiKey(ctx);
      const tokenResponse = await ctx.request(joinEndpoint(ctx.apiBaseUrl, profile.endpoints.dlToken), {
        method: 'POST',
        headers: authHeaders(ctx, { 'Content-Type': 'application/x-www-form-urlencoded' }),
        body: new URLSearchParams({ id: String(id) }),
        timeoutMs: 30_000,
        retryOnPost: false,
        logger: ctx.logger,
      });
      const downloadUrl = tokenResponse.json?.data;
      if (tokenResponse.status !== 200 || typeof downloadUrl !== 'string' || !/^https?:\/\//.test(downloadUrl)) {
        throw new HttpError(`ReelCore genDlToken 失败：HTTP ${tokenResponse.status}`, {
          status: tokenResponse.status,
        });
      }
      const response = await ctx.request(downloadUrl, {
        headers: { 'User-Agent': BROWSER_UA },
        timeoutMs: 60_000,
        logger: ctx.logger,
      });
      if (response.status !== 200) {
        throw new HttpError(`ReelCore 下载重签种子失败：HTTP ${response.status}`, { status: response.status });
      }
      if (response.bytes[0] !== 0x64) {
        throw new HttpError('ReelCore 下载回来的不是 bencode 字典');
      }
      return { buffer: response.bytes, filename: `${ctx.siteId}_${id}.torrent` };
    },
  };

  return adapter;
}
