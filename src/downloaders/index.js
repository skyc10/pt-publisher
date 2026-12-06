import { PtError } from '../core/errors.js';
import { readSecret, qbCredentials } from '../core/secrets.js';
import { QBittorrent } from './qbittorrent.js';

/** 按 config.downloaders[name] 创建一个下载器客户端（P0 只支持 qBittorrent）。 */
export async function createDownloader({ name, config, secretsDir, env = process.env, logger, request }) {
  const cfg = config?.downloaders?.[name];
  if (!cfg) {
    throw new PtError(`未知下载器：${name}（可用：${Object.keys(config?.downloaders ?? {}).join(', ') || '无'}）`, {
      code: 'E_DOWNLOADER',
      exitCode: 2,
    });
  }
  if (cfg.type !== 'qbittorrent') {
    throw new PtError(`暂不支持的下载器类型：${cfg.type}`, { code: 'E_DOWNLOADER', exitCode: 2 });
  }

  const secret = await readSecret(cfg.secret, {
    secretsDir,
    env,
    warn: (message) => logger?.warn?.(message),
  });
  const credentials = qbCredentials(secret.value, cfg.username);
  const client = new QBittorrent({
    baseUrl: cfg.baseUrl,
    username: credentials.username,
    password: credentials.password,
    referer: cfg.referer,
    request,
    logger,
  });
  return { name, type: cfg.type, cfg, client };
}
