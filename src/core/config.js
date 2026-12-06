import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { ConfigError } from './errors.js';
import { assertSafeName, defaultConfigDir, defaultWorkDir, expandHome } from './paths.js';

export const CONFIG_ENV = 'PT_PUBLISHER_CONFIG';
export const CONFIG_BASENAME = 'pt-publisher.config.json';
export const CONFIG_VERSION = 1;

const TOP_LEVEL = new Set([
  '$schema',
  'version',
  'mode',
  'workDir',
  'secretsDir',
  'defaults',
  'sites',
  'downloaders',
  'imageHost',
  'integrations',
  'media',
  'make',
  'limits',
  'http',
  'logging',
]);

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isHttpUrl = (value) => {
  try {
    const url = new URL(String(value));
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
};
const isSafeName = (value) => {
  try {
    assertSafeName(value);
    return true;
  } catch {
    return false;
  }
};

/** 配置文件查找顺序：--config > 环境变量 > 当前目录 > 用户配置目录。 */
export function candidateConfigPaths({ cwd = process.cwd(), env = process.env } = {}) {
  const list = [];
  if (env[CONFIG_ENV]) list.push(resolve(cwd, expandHome(env[CONFIG_ENV])));
  list.push(resolve(cwd, CONFIG_BASENAME));
  list.push(join(defaultConfigDir(), 'config.json'));
  return [...new Set(list)];
}

/**
 * 读取并规范化配置。
 * @returns {Promise<{config: object, errors: string[], warnings: string[], file: string}>}
 */
export async function loadConfig({ file, cwd = process.cwd(), env = process.env, required = true } = {}) {
  const candidates = file ? [resolve(cwd, expandHome(file))] : candidateConfigPaths({ cwd, env });

  for (const path of candidates) {
    let raw;
    try {
      raw = await readFile(path, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') continue;
      throw new ConfigError(`配置文件不可读：${path}（${err.code ?? err.message}）`);
    }
    let data;
    try {
      data = JSON.parse(raw);
    } catch (err) {
      throw new ConfigError(`配置文件不是合法 JSON：${path}\n${err.message}`);
    }
    return normalizeConfig(data, { file: path });
  }

  if (!required) return undefined;
  throw new ConfigError(
    `找不到配置文件。已尝试：\n${candidates.map((p) => `  - ${p}`).join('\n')}\n` +
      `请先复制 config.example.json 到 ${join(defaultConfigDir(), 'config.json')}`,
  );
}

/** 填默认值并校验；不抛错，把问题收集到 errors/warnings 供 `config check` 展示。 */
export function normalizeConfig(raw, { file } = {}) {
  if (!isObject(raw)) throw new ConfigError('配置顶层必须是对象');

  const errors = [];
  const warnings = [];
  for (const key of Object.keys(raw)) {
    if (!TOP_LEVEL.has(key)) warnings.push(`未知顶层字段 "${key}"（已忽略）`);
  }

  const config = {
    version: raw.version ?? CONFIG_VERSION,
    mode: raw.mode ?? 'standalone',
    workDir: raw.workDir ?? defaultWorkDir(),
    secretsDir: raw.secretsDir ?? join(defaultConfigDir(), 'secrets'),
    defaults: { sites: [], downloader: undefined, ...(raw.defaults ?? {}) },
    sites: raw.sites ?? {},
    downloaders: raw.downloaders ?? {},
    imageHost: { type: 'none', ...(raw.imageHost ?? {}) },
    integrations: (() => {
      const rawIntegrations = isObject(raw.integrations) ? raw.integrations : {};
      const rawPtTools = isObject(rawIntegrations.ptTools) ? rawIntegrations.ptTools : {};
      return { ...rawIntegrations, ptTools: { enabled: false, timeoutMs: 30000, ...rawPtTools } };
    })(),
    media: {
      ffmpeg: 'ffmpeg',
      ffprobe: 'ffprobe',
      mediainfo: 'mediainfo',
      mktorrent: 'mktorrent',
      screenshots: 3,
      width: 1920,
      maxScreenshotBytes: 2 * 1024 * 1024,
      ...(raw.media ?? {}),
    },
    make: {
      announce: 'https://tracker.example.com/announce',
      pieceLength: 0,
      threads: 1,
      ...(raw.make ?? {}),
    },
    limits: {
      minIntervalMs: 60000,
      maxBatch: 5,
      maxTorrentBytes: 10 * 1024 * 1024,
      maxContentBytes: 0,
      requirePrivate: true,
      ...(raw.limits ?? {}),
    },
    http: {
      timeoutMs: 30000,
      retries: 2,
      retryOnPost: false,
      userAgent: 'pt-publisher/0.1',
      ...(raw.http ?? {}),
    },
    logging: { level: 'info', ...(raw.logging ?? {}) },
  };

  validateConfig(config, { errors, warnings });
  return { config, errors, warnings, file };
}

export function validateConfig(config, { errors = [], warnings = [] } = {}) {
  if (config.version !== CONFIG_VERSION) {
    errors.push(`version 必须是 ${CONFIG_VERSION}，当前是 ${JSON.stringify(config.version)}`);
  }
  if (!['standalone', 'relay'].includes(config.mode)) {
    errors.push(`mode 只能是 standalone 或 relay，当前是 ${JSON.stringify(config.mode)}`);
  } else if (config.mode === 'relay') {
    warnings.push('relay（双机接力）属于 P1，当前版本只实现 standalone');
  }
  if (typeof config.workDir !== 'string' || !config.workDir.trim()) errors.push('workDir 必须是非空字符串');
  if (typeof config.secretsDir !== 'string' || !config.secretsDir.trim()) errors.push('secretsDir 必须是非空字符串');

  if (!isObject(config.sites) || Object.keys(config.sites).length === 0) {
    errors.push('sites 至少需要一个站点');
  } else {
    for (const [id, site] of Object.entries(config.sites)) {
      if (!isSafeName(id)) errors.push(`sites 键名非法：${JSON.stringify(id)}`);
      if (!isObject(site)) {
        errors.push(`sites.${id} 必须是对象`);
        continue;
      }
      if (typeof site.profile !== 'string' || !site.profile.trim()) errors.push(`sites.${id}.profile 必须是非空字符串`);
      if (!isHttpUrl(site.baseUrl)) errors.push(`sites.${id}.baseUrl 必须是 http(s) URL`);
      if (site.enabled !== undefined && typeof site.enabled !== 'boolean') errors.push(`sites.${id}.enabled 必须是布尔值`);
      if (site.auth !== undefined) {
        if (!isObject(site.auth)) errors.push(`sites.${id}.auth 必须是对象`);
        else {
          if (site.auth.type !== undefined && !['cookie', 'api-key', 'none'].includes(site.auth.type)) {
            errors.push(`sites.${id}.auth.type 只能是 cookie / api-key / none`);
          }
          if (site.auth.type !== 'none' && !isSafeName(site.auth.secret)) {
            errors.push(`sites.${id}.auth.secret 必须是合法逻辑名（字母数字 . _ -）`);
          }
        }
      }
      if (site.options !== undefined && !isObject(site.options)) errors.push(`sites.${id}.options 必须是对象`);
    }
  }

  if (!isObject(config.downloaders) || Object.keys(config.downloaders).length === 0) {
    errors.push('downloaders 至少需要一个下载器');
  } else {
    for (const [id, downloader] of Object.entries(config.downloaders)) {
      if (!isSafeName(id)) errors.push(`downloaders 键名非法：${JSON.stringify(id)}`);
      if (!isObject(downloader)) {
        errors.push(`downloaders.${id} 必须是对象`);
        continue;
      }
      if (downloader.type !== 'qbittorrent') errors.push(`downloaders.${id}.type 当前只支持 qbittorrent`);
      if (!isHttpUrl(downloader.baseUrl)) errors.push(`downloaders.${id}.baseUrl 必须是 http(s) URL`);
      if (!isSafeName(downloader.secret)) errors.push(`downloaders.${id}.secret 必须是合法逻辑名`);
      if (typeof downloader.savepath !== 'string' || !downloader.savepath.trim()) {
        errors.push(`downloaders.${id}.savepath 必须是非空字符串`);
      }
      if (downloader.category !== undefined && typeof downloader.category !== 'string') {
        errors.push(`downloaders.${id}.category 必须是字符串`);
      }
    }
  }

  if (config.defaults?.downloader && !config.downloaders?.[config.defaults.downloader]) {
    errors.push(`defaults.downloader 指向不存在的下载器：${config.defaults.downloader}`);
  }
  if (config.defaults?.sites !== undefined) {
    if (!Array.isArray(config.defaults.sites)) errors.push('defaults.sites 必须是数组');
    else {
      for (const id of config.defaults.sites) {
        if (!config.sites?.[id]) errors.push(`defaults.sites 指向不存在的站点：${id}`);
      }
    }
  }

  const integrations = config.integrations;
  if (!isObject(integrations)) errors.push('integrations 必须是对象');
  else if (integrations.ptTools !== undefined) {
    const ptTools = integrations.ptTools;
    if (!isObject(ptTools)) errors.push('integrations.ptTools 必须是对象');
    else {
      if (typeof ptTools.enabled !== 'boolean') errors.push('integrations.ptTools.enabled 必须是布尔值');
      if (ptTools.enabled) {
        if (!isHttpUrl(ptTools.url)) errors.push('integrations.ptTools.url 必须是 http(s) URL');
        if (!isSafeName(ptTools.tokenSecret)) errors.push('integrations.ptTools.tokenSecret 必须是合法逻辑名');
      } else {
        if (ptTools.url && !isHttpUrl(ptTools.url)) errors.push('integrations.ptTools.url 必须是 http(s) URL');
        if (ptTools.tokenSecret && !isSafeName(ptTools.tokenSecret)) errors.push('integrations.ptTools.tokenSecret 必须是合法逻辑名');
      }
      if (ptTools.timeoutMs !== undefined && (!Number.isInteger(ptTools.timeoutMs) || ptTools.timeoutMs < 1000 || ptTools.timeoutMs > 120000)) {
        errors.push('integrations.ptTools.timeoutMs 必须是 1000–120000 的整数');
      }
      if (ptTools.defaultDownloaderId !== undefined && !Number.isInteger(ptTools.defaultDownloaderId)) {
        errors.push('integrations.ptTools.defaultDownloaderId 必须是整数');
      }
    }
  }

  const imageHost = config.imageHost;
  if (!isObject(imageHost) || !['none', 'lsky'].includes(imageHost.type)) {
    errors.push('imageHost.type 只能是 none 或 lsky');
  } else if (imageHost.type === 'lsky') {
    if (!isHttpUrl(imageHost.baseUrl)) errors.push('imageHost.baseUrl 必须是 http(s) URL');
    if (!isSafeName(imageHost.secret)) errors.push('imageHost.secret 必须是合法逻辑名');
  }

  const media = config.media;
  if (!isObject(media)) errors.push('media 必须是对象');
  else {
    for (const key of ['ffmpeg', 'ffprobe', 'mediainfo', 'mktorrent']) {
      if (typeof media[key] !== 'string' || !media[key].trim()) errors.push(`media.${key} 必须是非空字符串`);
    }
    if (!Number.isInteger(media.screenshots) || media.screenshots < 1 || media.screenshots > 9) {
      errors.push('media.screenshots 必须是 1–9 的整数');
    }
    if (!Number.isInteger(media.width) || media.width < 320) errors.push('media.width 必须是 >= 320 的整数');
    if (!Number.isInteger(media.maxScreenshotBytes) || media.maxScreenshotBytes < 1024) {
      errors.push('media.maxScreenshotBytes 必须是 >= 1024 的整数');
    }
  }

  const make = config.make;
  if (!isObject(make)) errors.push('make 必须是对象');
  else {
    if (!isHttpUrl(make.announce)) errors.push('make.announce 必须是 http(s) URL');
    if (!Number.isInteger(make.pieceLength) || (make.pieceLength !== 0 && (make.pieceLength < 18 || make.pieceLength > 25))) {
      errors.push('make.pieceLength 必须是 0 或 18–25 的整数（0 = 自动）');
    }
    if (!Number.isInteger(make.threads) || make.threads < 1 || make.threads > 8) {
      errors.push('make.threads 必须是 1–8 的整数');
    }
  }

  const limits = config.limits;
  if (!isObject(limits)) errors.push('limits 必须是对象');
  else {
    if (!Number.isFinite(limits.minIntervalMs) || limits.minIntervalMs < 0) errors.push('limits.minIntervalMs 必须 >= 0');
    if (!Number.isInteger(limits.maxBatch) || limits.maxBatch < 1) errors.push('limits.maxBatch 必须是 >= 1 的整数');
    if (!Number.isInteger(limits.maxTorrentBytes) || limits.maxTorrentBytes < 0) {
      errors.push('limits.maxTorrentBytes 必须是 >= 0 的整数（0 = 不限制）');
    }
    if (!Number.isInteger(limits.maxContentBytes) || limits.maxContentBytes < 0) {
      errors.push('limits.maxContentBytes 必须是 >= 0 的整数（0 = 不限制）');
    }
    if (typeof limits.requirePrivate !== 'boolean') errors.push('limits.requirePrivate 必须是布尔值');
  }

  const http = config.http;
  if (!isObject(http)) errors.push('http 必须是对象');
  else {
    if (!Number.isInteger(http.timeoutMs) || http.timeoutMs < 1000) errors.push('http.timeoutMs 必须是 >= 1000 的整数');
    if (!Number.isInteger(http.retries) || http.retries < 0 || http.retries > 5) errors.push('http.retries 必须是 0–5 的整数');
    if (typeof http.retryOnPost !== 'boolean') errors.push('http.retryOnPost 必须是布尔值');
    if (typeof http.userAgent !== 'string' || !http.userAgent.trim()) errors.push('http.userAgent 必须是非空字符串');
  }

  if (!isObject(config.logging) || !['error', 'warn', 'info', 'debug'].includes(config.logging.level)) {
    errors.push('logging.level 只能是 error / warn / info / debug');
  }

  return { errors, warnings };
}

/** 给 `config check` 用的摘要，不含任何凭据值。 */
export function configSummary({ config, errors, warnings, file }) {
  return {
    ok: errors.length === 0,
    file,
    version: config.version,
    mode: config.mode,
    workDir: config.workDir,
    secretsDir: config.secretsDir,
    sites: Object.keys(config.sites),
    downloaders: Object.keys(config.downloaders),
    errors,
    warnings,
  };
}
