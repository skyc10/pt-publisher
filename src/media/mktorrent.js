import { execFile as execFileCallback } from 'node:child_process';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { PtError } from '../core/errors.js';
import { parseTorrentFile } from '../core/torrent.js';

const execFileAsync = promisify(execFileCallback);

/** 自动选择 mktorrent 的 `-l`（log2 piece length），让 piece 数落在合理区间。 */
export function selectPieceLength(
  totalBytes,
  { minLog2 = 18, maxLog2 = 25, targetPieces = 8000, maxPieces = 20000 } = {},
) {
  let log2 = minLog2;
  while (log2 < maxLog2 && Math.ceil(totalBytes / 2 ** log2) > targetPieces) log2 += 1;
  while (log2 < maxLog2 && Math.ceil(totalBytes / 2 ** log2) > maxPieces) log2 += 1;
  return log2;
}

export function pieceCountFor(totalBytes, log2) {
  return Math.ceil(totalBytes / 2 ** log2);
}

/** 目录或文件的真实内容字节数；跳过符号链接，避免把链接目标算进来。 */
export async function measurePath(target) {
  const info = await stat(target);
  if (info.isFile()) return info.size;
  if (!info.isDirectory()) throw new PtError(`不是文件或目录：${target}`, { code: 'E_MAKE', exitCode: 2 });
  let total = 0;
  for (const entry of await readdir(target, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    total += await measurePath(join(target, entry.name));
  }
  return total;
}

export function buildMktorrentArgs({ path, output, announce, pieceLength, threads = 1, privateFlag = true }) {
  const args = [];
  if (privateFlag) args.push('-p');
  args.push('-l', String(pieceLength), '-a', announce, '-o', output);
  if (Number(threads) > 1) args.push('-t', String(threads));
  args.push(path);
  return args;
}

/**
 * 用 mktorrent 生成私有 v1 种子。
 * - 默认 `-p`（private=1）；
 * - piece length 未指定时按内容体积自动选择；
 * - announce 未指定时用占位 tracker（真实发种前必须换成站点 announce）。
 */
export async function runMktorrent({
  path,
  output,
  announce,
  pieceLength = 0,
  threads = 1,
  privateFlag = true,
  execFile = execFileAsync,
  logger,
} = {}) {
  if (!path) throw new PtError('make: 缺少 --path', { code: 'E_MAKE', exitCode: 2 });
  if (!output) throw new PtError('make: 缺少 --output', { code: 'E_MAKE', exitCode: 2 });

  const source = resolve(path);
  const target = resolve(output);
  const contentBytes = await measurePath(source);
  const requestedPieceLength = Number(pieceLength ?? 0);
  if (requestedPieceLength !== 0 && (!Number.isInteger(requestedPieceLength) || requestedPieceLength < 18 || requestedPieceLength > 25)) {
    throw new PtError('make: pieceLength 必须是 0 或 18–25 的整数', { code: 'E_MAKE', exitCode: 2 });
  }
  const log2 = requestedPieceLength > 0 ? requestedPieceLength : selectPieceLength(contentBytes);
  const tracker = announce || 'https://tracker.example.com/announce';
  if (!/^https?:\/\//i.test(tracker)) {
    throw new PtError('make: announce 必须是 http(s) URL', { code: 'E_MAKE', exitCode: 2 });
  }

  await mkdir(dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.${Date.now().toString(36)}.tmp`;
  const args = buildMktorrentArgs({ path: source, output: tmp, announce: tracker, pieceLength: log2, threads, privateFlag });

  logger?.info?.(`[make] mktorrent -l ${log2}（${pieceCountFor(contentBytes, log2)} pieces）`);
  try {
    await execFile('mktorrent', args, { timeout: 6 * 3600_000, maxBuffer: 4 * 1024 * 1024 });
    await rename(tmp, target);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw new PtError(`mktorrent 失败：${err.message}`, { code: 'E_MAKE', exitCode: 1, cause: err });
  }

  const torrent = await parseTorrentFile(target);
  if (privateFlag && !torrent.privateFlag) {
    throw new PtError('mktorrent 生成的种子不是 private=1，已中止', { code: 'E_MAKE', exitCode: 1 });
  }
  const torrentBytes = (await stat(target)).size;

  return {
    ok: true,
    path: target,
    name: torrent.name,
    infoHash: torrent.infoHash,
    contentBytes,
    torrentBytes,
    pieceLength: torrent.pieceLength,
    pieceCount: torrent.pieceCount,
    privateFlag: torrent.privateFlag,
    announceHost: new URL(tracker).host,
  };
}
