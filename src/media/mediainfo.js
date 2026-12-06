import { execFile as execFileCallback } from 'node:child_process';
import { mkdir, readdir, stat } from 'node:fs/promises';
import { basename, extname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { PtError } from '../core/errors.js';
import { redact } from '../core/redact.js';

const execFileAsync = promisify(execFileCallback);
const VIDEO_EXTENSIONS = new Set(['.mkv', '.mp4', '.ts', '.m2ts', '.avi', '.mov', '.wmv', '.flv', '.webm']);

/**
 * MediaInfo 脱敏：
 * - Complete name / Folder name / File name 只保留文件名或 `.`；
 * - 不输出任何本机/VPS 目录结构。
 */
export function scrubMediaInfo(text, videoPath) {
  const name = basename(String(videoPath ?? ''));
  return String(text ?? '')
    .replace(/^(Complete name\s*:\s*).*$/gim, `$1${name}`)
    .replace(/^(CompleteName\s*:\s*).*$/gim, `$1${name}`)
    .replace(/^(Folder name\s*:\s*).*$/gim, '$1.')
    .replace(/^(FolderName\s*:\s*).*$/gim, '$1.')
    .replace(/^(File name\s*:\s*).*$/gim, `$1${name}`)
    .replace(/^(FileName\s*:\s*).*$/gim, `$1${name}`)
    .trim();
}

export async function genMediaInfo(videoPath, { mediainfo = 'mediainfo', execFile = execFileAsync } = {}) {
  try {
    const { stdout } = await execFile(mediainfo, ['--Language=raw', videoPath], {
      timeout: 120_000,
      maxBuffer: 8 * 1024 * 1024,
    });
    return scrubMediaInfo(stdout, videoPath);
  } catch (err) {
    throw new PtError(`mediainfo 失败：${redact(err.message)}`, { code: 'E_MEDIAINFO', exitCode: 1, cause: err });
  }
}

export async function probeDuration(videoPath, { ffprobe = 'ffprobe', execFile = execFileAsync } = {}) {
  const { stdout } = await execFile(
    ffprobe,
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', videoPath],
    { timeout: 120_000, maxBuffer: 1024 * 1024 },
  );
  const seconds = Number(String(stdout).trim());
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new PtError(`ffprobe: 读不到时长 ${basename(videoPath)}`, { code: 'E_FFPROBE', exitCode: 1 });
  }
  return seconds;
}

export function buildScreenshotArgs({ ffmpeg = 'ffmpeg', videoPath, outPath, seconds, width = 1920, quality = 2 }) {
  return [
    '-nostdin',
    '-y',
    '-ss',
    String(Math.max(1, Math.floor(seconds))),
    '-i',
    videoPath,
    '-frames:v',
    '1',
    '-vf',
    `scale=${width}:-2:flags=lanczos`,
    '-q:v',
    String(quality),
    outPath,
  ];
}

/**
 * 截 3 张 JPG（默认 1920 宽），并保证单张 <= maxBytes。
 * 超过上限时依次提高 `-q:v`（2 → 4 → 6 → 8）重编码。
 */
export async function genScreenshots(
  videoPath,
  outDir,
  {
    count = 3,
    width = 1920,
    ffmpeg = 'ffmpeg',
    ffprobe = 'ffprobe',
    maxBytes = 2 * 1024 * 1024,
    execFile = execFileAsync,
    logger,
  } = {},
) {
  const duration = await probeDuration(videoPath, { ffprobe, execFile });
  await mkdir(outDir, { recursive: true });
  const fractions =
    count === 3
      ? [0.15, 0.5, 0.85]
      : Array.from({ length: count }, (_, index) => 0.1 + (0.8 * index) / Math.max(1, count - 1));

  const shots = [];
  for (let index = 0; index < fractions.length; index += 1) {
    const outPath = join(outDir, `shot${index + 1}.jpg`);
    const seconds = Math.max(1, Math.floor(duration * fractions[index]));
    let bytes = 0;
    let lastError;

    for (const quality of [2, 4, 6, 8]) {
      try {
        const args = buildScreenshotArgs({ ffmpeg, videoPath, outPath, seconds, width, quality });
        await execFile(ffmpeg, args, { timeout: 300_000, maxBuffer: 8 * 1024 * 1024 });
        bytes = (await stat(outPath)).size;
        lastError = undefined;
        if (bytes <= maxBytes) break;
        logger?.warn?.(`[prepare] shot${index + 1}.jpg ${bytes} 字节超过上限，尝试 -q:v ${quality + 2}`);
      } catch (err) {
        lastError = err;
      }
    }

    if (lastError) throw new PtError(`ffmpeg 截图失败：${redact(lastError.message)}`, { code: 'E_FFMPEG', exitCode: 1 });
    if (bytes > maxBytes) {
      throw new PtError(`截图 shot${index + 1}.jpg 超过 ${maxBytes} 字节上限`, { code: 'E_FFMPEG', exitCode: 1 });
    }
    shots.push({ path: outPath, bytes });
  }
  return shots;
}

/** 目录里体积最大的视频文件（用于 `prepare --path`）。 */
export async function findLargestVideo(dir) {
  const root = resolve(dir);
  let best;
  async function walk(current) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const path = join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(path);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!VIDEO_EXTENSIONS.has(extname(entry.name).toLowerCase())) continue;
      const info = await stat(path);
      if (!best || info.size > best.size) best = { path, size: info.size };
    }
  }
  await walk(root);
  if (!best) throw new PtError(`目录里找不到视频文件：${root}`, { code: 'E_MEDIA', exitCode: 2 });
  return best;
}
