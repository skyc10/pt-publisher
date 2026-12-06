import { PtError } from '../core/errors.js';
import { request as defaultRequest } from '../core/http.js';
import { redact } from '../core/redact.js';
import { readSecret } from '../core/secrets.js';
import { VERSION } from '../version.js';

const PROTOCOL_VERSION = '2025-03-26';
const DEFAULT_TIMEOUT = 30_000;

export class PtToolsError extends PtError {
  constructor(message, { status, code = 'E_PTTOOLS', cause } = {}) {
    super(message, { code, exitCode: 1, cause });
    this.name = 'PtToolsError';
    this.status = status;
  }
}

function headerOf(response, name) {
  const headers = response?.headers;
  if (!headers) return undefined;
  if (typeof headers.get === 'function') return headers.get(name) ?? headers.get(name.toLowerCase());
  return headers[name] ?? headers[name.toLowerCase()];
}

function parseSse(text) {
  const events = [];
  let data = [];
  const flush = () => {
    if (!data.length) return;
    const raw = data.join('\n');
    data = [];
    try {
      events.push(JSON.parse(raw));
    } catch {
      // 非 JSON 的 SSE 事件忽略
    }
  };
  for (const line of String(text).split(/\r?\n/)) {
    if (line.startsWith('data:')) data.push(line.slice(5).trim());
    else if (line === '') flush();
  }
  flush();
  return events.findLast((event) => event && (event.result !== undefined || event.error !== undefined)) ?? events.at(-1);
}

function parseResponse(text, contentType) {
  const raw = String(text ?? '');
  if (String(contentType ?? '').includes('text/event-stream') || /^\s*data:/m.test(raw)) {
    const event = parseSse(raw);
    if (!event) throw new PtToolsError('pt-tools MCP 返回了空 SSE 响应');
    return event;
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new PtToolsError('pt-tools MCP 返回不是合法 JSON');
  }
}

function contentText(result) {
  if (!Array.isArray(result?.content)) return '';
  return result.content
    .filter((item) => item?.type === 'text' && typeof item.text === 'string')
    .map((item) => item.text)
    .join('\n')
    .trim();
}

function parseToolResult(result, name, sanitize = redact) {
  if (!result) return null;
  if (result.isError) {
    throw new PtToolsError(`pt-tools 工具 ${name} 返回错误：${sanitize(contentText(result) || 'unknown')}`);
  }
  if (result.structuredContent !== undefined) return result.structuredContent;
  const text = contentText(result);
  if (text) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  return result;
}

function cleanArgs(value) {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined && item !== null));
}

/**
 * 轻量 MCP Streamable HTTP 客户端。
 * - JSON-RPC 2.0 over POST
 * - 兼容 application/json 与 text/event-stream
 * - 缓存 Mcp-Session-Id
 * - 所有错误消息先 redact，不泄露 Bearer token
 */
export class PtToolsClient {
  constructor({
    url,
    token,
    timeoutMs = DEFAULT_TIMEOUT,
    request = defaultRequest,
    logger,
    defaultDownloaderId,
    userAgent = `pt-publisher/${VERSION}`,
  }) {
    this.url = url;
    this.token = token;
    this.timeoutMs = timeoutMs;
    this.request = request;
    this.logger = logger;
    this.defaultDownloaderId = defaultDownloaderId;
    this.userAgent = userAgent;
    this.sessionId = undefined;
    this.initialized = false;
    this.nextId = 1;
  }

  safe(message) {
    let out = String(message ?? '');
    if (this.token) out = out.split(this.token).join('***');
    return redact(out);
  }

  headers() {
    const headers = {
      Authorization: `Bearer ${this.token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'User-Agent': this.userAgent,
    };
    if (this.sessionId) headers['Mcp-Session-Id'] = this.sessionId;
    return headers;
  }

  async post(payload, { expectResponse = true } = {}) {
    let response;
    try {
      response = await this.request(this.url, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify(payload),
        timeoutMs: this.timeoutMs,
        retryOnPost: false,
        logger: this.logger,
      });
    } catch (err) {
      throw new PtToolsError(`pt-tools MCP 请求失败：${this.safe(err.message)}`, { cause: err });
    }

    const sessionId = headerOf(response, 'mcp-session-id');
    if (sessionId) this.sessionId = sessionId;
    if (!expectResponse) return response;

    if (response.status < 200 || response.status >= 300) {
      throw new PtToolsError(`pt-tools MCP HTTP ${response.status}`, { status: response.status });
    }

    const data = parseResponse(response.text, headerOf(response, 'content-type'));
    if (data?.error) {
      throw new PtToolsError(
        `pt-tools MCP 错误 ${data.error.code ?? ''}：${this.safe(data.error.message ?? '')}`,
        { status: response.status },
      );
    }
    return data;
  }

  async initialize() {
    if (this.initialized) return { sessionId: this.sessionId };
    const data = await this.post({
      jsonrpc: '2.0',
      id: this.nextId++,
      method: 'initialize',
      params: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'pt-publisher', version: VERSION },
      },
    });
    if (!data?.result) throw new PtToolsError('pt-tools MCP initialize 未返回 result');
    this.initialized = true;
    try {
      await this.post({ jsonrpc: '2.0', method: 'notifications/initialized' }, { expectResponse: false });
    } catch (err) {
      this.logger?.warn?.(`pt-tools initialized 通知失败：${this.safe(err.message)}`);
    }
    return { sessionId: this.sessionId, result: data.result };
  }

  async callTool(name, args = {}) {
    await this.initialize();
    const payload = {
      jsonrpc: '2.0',
      id: this.nextId++,
      method: 'tools/call',
      params: { name, arguments: cleanArgs(args) },
    };

    try {
      const data = await this.post(payload);
      return parseToolResult(data?.result, name, (text) => this.safe(text));
    } catch (err) {
      // 会话过期通常为 404；400 可能是参数错误，写操作不重试以免重复推送
      if (err?.status === 404) {
        this.sessionId = undefined;
        this.initialized = false;
        await this.initialize();
        const data = await this.post({ ...payload, id: this.nextId++ });
        return parseToolResult(data?.result, name, (text) => this.safe(text));
      }
      throw err;
    }
  }

  async getDownloaderStats({ downloaderId } = {}) {
    return this.callTool('get_downloader_stats', cleanArgs({ downloader_id: downloaderId }));
  }

  async searchTorrents({ keyword, sites, category, freeOnly, minSeeders, limit } = {}) {
    return this.callTool(
      'search_torrents',
      cleanArgs({
        keyword,
        sites,
        category,
        free_only: freeOnly,
        min_seeders: minSeeders,
        limit,
      }),
    );
  }

  async pushTorrent({ site, torrentId, torrentUrl, downloaderId, category, tags, savePath, confirm } = {}) {
    return this.callTool(
      'push_torrent',
      cleanArgs({
        site,
        torrent_id: torrentId,
        torrent_url: torrentUrl,
        downloader_id: downloaderId,
        category,
        tags,
        save_path: savePath,
        confirm,
      }),
    );
  }

  async listDownloaderTorrents({ downloaderId, state, keyword, sort, order, page, pageSize } = {}) {
    return this.callTool(
      'list_downloader_torrents',
      cleanArgs({
        downloader_id: downloaderId,
        state,
        keyword,
        sort,
        order,
        page,
        page_size: pageSize,
      }),
    );
  }

  async recognizeMedia({ title, subtitle, imdbId } = {}) {
    return this.callTool('recognize_media', cleanArgs({ title, subtitle, imdb_id: imdbId }));
  }

  async previewMediaOrganize({ downloaderId, hash, mediaType, tmdbId, libraryId } = {}) {
    return this.callTool(
      'preview_media_organize',
      cleanArgs({
        downloader_id: downloaderId,
        hash,
        media_type: mediaType,
        tmdb_id: tmdbId,
        library_id: libraryId,
      }),
    );
  }

  async organizeMedia({ downloaderId, hash, mediaType, tmdbId, libraryId, confirm } = {}) {
    return this.callTool(
      'organize_media',
      cleanArgs({
        downloader_id: downloaderId,
        hash,
        media_type: mediaType,
        tmdb_id: tmdbId,
        library_id: libraryId,
        confirm,
      }),
    );
  }
}

export function isPtToolsEnabled(config) {
  return config?.integrations?.ptTools?.enabled === true;
}

/** 按 config.integrations.ptTools 创建客户端；未启用返回 null。 */
export async function createPtToolsClient({
  config,
  secretsDir,
  env = process.env,
  request,
  logger,
} = {}) {
  const ptTools = config?.integrations?.ptTools;
  if (!ptTools?.enabled) return null;
  if (!ptTools.url) throw new PtToolsError('integrations.ptTools.url 未配置');
  if (!ptTools.tokenSecret) throw new PtToolsError('integrations.ptTools.tokenSecret 未配置');

  const secret = await readSecret(ptTools.tokenSecret, {
    secretsDir,
    env,
    warn: (message) => logger?.warn?.(message),
  });
  return new PtToolsClient({
    url: ptTools.url,
    token: secret.value,
    timeoutMs: ptTools.timeoutMs ?? DEFAULT_TIMEOUT,
    defaultDownloaderId: ptTools.defaultDownloaderId,
    request,
    logger,
  });
}
