import { redact } from '../core/redact.js';
import { createPtToolsClient } from '../integrations/pt-tools.js';

/**
 * 发布/回种成功后的可选整理。任何失败都只返回 organize 结果，
 * 不改变发布成功状态。
 */
export async function organizeAfterPublish({
  config,
  hash,
  downloaderId,
  mediaType,
  tmdbId,
  libraryId,
  env = process.env,
  logger,
  request,
} = {}) {
  try {
    const client = await createPtToolsClient({
      config,
      secretsDir: config?.secretsDir,
      env,
      logger,
      request,
    });
    if (!client) return { ok: false, skipped: true, error: 'integrations.ptTools 未启用' };
    if (!hash) return { ok: false, skipped: true, error: '没有可整理的 infoHash（回种未成功或 --no-seed）' };
    const result = await client.organizeMedia({
      downloaderId: downloaderId ?? client.defaultDownloaderId,
      hash,
      mediaType,
      tmdbId,
      libraryId,
      confirm: true,
    });
    return { ok: true, result };
  } catch (err) {
    return { ok: false, error: redact(err.message) };
  }
}
