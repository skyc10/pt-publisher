import { formatSize } from './torrent.js';

export const DEFAULT_LIMITS = {
  minIntervalMs: 60000,
  maxBatch: 5,
  maxTorrentBytes: 10 * 1024 * 1024,
  maxContentBytes: 0,
  requirePrivate: true,
};

/** 配置 limits 与 profile.limits 合并；profile 更具体，优先。 */
export function resolveLimits(config, profile) {
  return {
    ...DEFAULT_LIMITS,
    ...(config?.limits ?? {}),
    ...(profile?.limits ?? {}),
  };
}

/**
 * 发种前的硬性策略检查。只返回结构化错误，不抛错，便于 plan 一次性展示。
 * - maxTorrentBytes：.torrent 文件字节数上限（0 = 不限制）
 * - maxContentBytes：种子内容总字节数上限（0 = 不限制）
 * - requirePrivate：必须 private=1（BEP-27 私有种子）
 */
export function checkTorrentPolicy({ buffer, torrent, limits = {} }) {
  const errors = [];
  const maxTorrentBytes = Number(limits.maxTorrentBytes ?? 0);
  const maxContentBytes = Number(limits.maxContentBytes ?? 0);

  if (maxTorrentBytes > 0 && buffer.length > maxTorrentBytes) {
    errors.push(`.torrent 文件 ${formatSize(buffer.length)} 超过上限 ${formatSize(maxTorrentBytes)}`);
  }
  if (maxContentBytes > 0 && torrent.totalSize > maxContentBytes) {
    errors.push(`种子内容 ${formatSize(torrent.totalSize)} 超过单种上限 ${formatSize(maxContentBytes)}`);
  }
  if (limits.requirePrivate === true && !torrent.privateFlag) {
    errors.push('种子未设置 private=1（PT 站要求私有种子，请用 mktorrent 重新生成）');
  }

  return {
    ok: errors.length === 0,
    errors,
    values: {
      torrentBytes: buffer.length,
      contentBytes: torrent.totalSize,
      privateFlag: torrent.privateFlag,
      maxTorrentBytes,
      maxContentBytes,
      requirePrivate: limits.requirePrivate === true,
    },
  };
}
