import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { TorrentError } from './errors.js';
import { decode, findInfoRange } from './bencode.js';

/**
 * 解析 .torrent。announce / announce-list 会保留在返回值里，
 * 调用方在输出到日志或会话前必须用 publicTorrent() 剔除。
 */
export function parseTorrentBuffer(buf) {
  const root = decode(buf);
  if (!root || typeof root !== 'object' || Buffer.isBuffer(root)) {
    throw new TorrentError('torrent: 顶层不是字典');
  }
  const info = root.info;
  if (!info || typeof info !== 'object' || Buffer.isBuffer(info)) {
    throw new TorrentError('torrent: 缺少 info 字典');
  }

  const [start, end] = findInfoRange(buf);
  const infoHash = createHash('sha1').update(buf.subarray(start, end)).digest('hex');
  const files = Array.isArray(info.files) ? info.files : undefined;
  const totalSize = files
    ? files.reduce((sum, file) => sum + Number(file.length ?? 0), 0)
    : Number(info.length ?? 0);

  return {
    announce: root.announce ? root.announce.toString('utf8') : '',
    announceList: Array.isArray(root['announce-list'])
      ? root['announce-list'].map((tier) => (Array.isArray(tier) ? tier.map((url) => url.toString('utf8')) : []))
      : [],
    name: info.name ? info.name.toString('utf8') : '',
    infoHash,
    totalSize,
    pieceLength: Number(info['piece length'] ?? 0),
    pieceCount: Buffer.isBuffer(info.pieces) ? Math.floor(info.pieces.length / 20) : 0,
    fileCount: files ? files.length : 1,
    privateFlag: info.private === 1,
    comment: root.comment ? root.comment.toString('utf8') : undefined,
    createdBy: root['created by'] ? root['created by'].toString('utf8') : undefined,
  };
}

export async function parseTorrentFile(path) {
  return parseTorrentBuffer(await readFile(path));
}

/** 去掉 announce / announce-list，避免把 passkey 回显到会话或日志。 */
export function publicTorrent(torrent) {
  if (!torrent) return null;
  const { announce, announceList, ...safe } = torrent;
  return safe;
}

export function formatSize(bytes) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = Number(bytes);
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(2)} ${units[index]}`;
}

/**
 * 解析 NexusPHP 列表页的大小文本（"2.93 GB"、"1,024.00 MB"）。
 * 站点只显示两位小数，返回的是区间而非精确字节。
 */
export function parseSizeText(text) {
  const match = /([\d,]+(?:\.\d+)?)\s*(B|KB|MB|GB|TB|KiB|MiB|GiB|TiB)/i.exec(String(text ?? ''));
  if (!match) return undefined;
  const raw = match[1].replace(/,/g, '');
  const value = Number(raw);
  const unitKey = match[2].toLowerCase();
  const unit = {
    b: 1,
    kb: 1024,
    mb: 1024 ** 2,
    gb: 1024 ** 3,
    tb: 1024 ** 4,
    kib: 1024,
    mib: 1024 ** 2,
    gib: 1024 ** 3,
    tib: 1024 ** 4,
  }[unitKey];
  if (!Number.isFinite(value) || !unit) return undefined;
  const decimals = (raw.split('.')[1] ?? '').length;
  const half = 0.5 * 10 ** -decimals * unit;
  const bytes = value * unit;
  return { bytes, lo: bytes - half, hi: bytes + half, unit: match[2] };
}

/** 列出 .torrent 里的文件清单（含根目录名）。 */
export function listTorrentFiles(buf) {
  const root = decode(buf);
  const info = root?.info;
  if (!info || typeof info !== 'object' || Buffer.isBuffer(info)) throw new TorrentError('torrent: 缺少 info 字典');
  const rootName = info.name ? info.name.toString('utf8') : '';
  const files = Array.isArray(info.files) ? info.files : undefined;
  if (!files) return [{ path: rootName, size: Number(info.length ?? 0) }];
  return files.map((file) => ({
    path: [rootName, ...(file.path ?? []).map((part) => part.toString('utf8'))].filter(Boolean).join('/'),
    size: Number(file.length ?? 0),
  }));
}

/** 核验站内重签种子与本地种子是不是同一份内容。 */
export function compareTorrentFiles(buf, local) {
  const parsed = parseTorrentBuffer(buf);
  if (parsed.totalSize !== local.totalSize) {
    const remoteText = formatSize(parsed.totalSize);
    const localText = formatSize(local.totalSize);
    const detail =
      remoteText === localText
        ? `${remoteText}（站内 ${parsed.totalSize} B vs 本地 ${local.totalSize} B）`
        : `${remoteText} vs ${localText}`;
    return { ok: false, reason: `总大小不同：${detail}` };
  }

  let remote;
  try {
    remote = listTorrentFiles(buf);
  } catch (err) {
    return { ok: false, reason: `站内种子解析失败：${err.message}` };
  }
  if (remote.length !== local.files.length) {
    return { ok: false, reason: `文件数不同：站内 ${remote.length} vs 本地 ${local.files.length}` };
  }
  const key = (file) => `${file.path}\u0000${file.size}`;
  const have = new Set(remote.map(key));
  const missing = local.files.filter((file) => !have.has(key(file)));
  if (missing.length) {
    return { ok: false, reason: `文件清单不一致：${missing.length} 个本地文件在站内种子里找不到（如 ${missing[0].path}）` };
  }
  return { ok: true, reason: '总大小与文件清单完全一致' };
}
