import { stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { PtError } from '../core/errors.js';
import { atomicWrite, resolveWorkDir } from '../core/paths.js';
import { redact } from '../core/redact.js';
import { readSecret } from '../core/secrets.js';
import { createImageHost } from '../imagehosts/lsky.js';
import { mergeRecognition } from '../integrations/recognize.js';
import { genMediaInfo, genScreenshots } from '../media/mediainfo.js';

function slug(value) {
  return String(value ?? 'video')
    .replace(/\.[^.]+$/, '')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .slice(0, 60) || 'video';
}

function stamp() {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-');
}

/**
 * 生成 MediaInfo + 截图（可选上传图床）。
 *
 * - imageHost=none：只生成本地 JPG（<= maxScreenshotBytes），返回本地路径，不联网；
 * - imageHost=lsky：上传截图并返回外链；
 * - MediaInfo 已经过 scrubMediaInfo，不含本机/VPS 目录结构。
 */
export async function prepareRelease({
  videoPath,
  outPath,
  meta = {},
  config,
  env = process.env,
  logger,
  request,
  execFile,
  generateMediaInfo = genMediaInfo,
  generateScreenshots = genScreenshots,
  recognize,
  imageHost,
  workDir,
} = {}) {
  if (!videoPath) throw new PtError('prepare: 缺少 --video（或用 --path 指定目录）', { code: 'E_PREPARE', exitCode: 2 });
  const info = await stat(videoPath).catch((err) => {
    throw new PtError(`prepare: 读不到视频文件 ${videoPath}（${err.code ?? err.message}）`, {
      code: 'E_PREPARE',
      exitCode: 2,
    });
  });
  if (!info.isFile()) throw new PtError(`prepare: 不是文件：${videoPath}`, { code: 'E_PREPARE', exitCode: 2 });

  const mediaInfo = await generateMediaInfo(videoPath, {
    mediainfo: config.media.mediainfo,
    execFile,
  });

  const baseDir = join(
    workDir ?? resolveWorkDir(config),
    'prepared',
    `${slug(basename(videoPath))}-${stamp()}`,
  );
  const shots = await generateScreenshots(videoPath, baseDir, {
    count: config.media.screenshots,
    width: config.media.width,
    maxBytes: config.media.maxScreenshotBytes ?? 2 * 1024 * 1024,
    ffmpeg: config.media.ffmpeg,
    ffprobe: config.media.ffprobe,
    execFile,
    logger,
  });

  const type = config.imageHost?.type ?? 'none';
  let host = imageHost;
  if (!host && type === 'lsky') {
    const secret = await readSecret(config.imageHost.secret, {
      secretsDir: config.secretsDir,
      env,
      warn: (message) => logger?.warn?.(message),
    });
    host = createImageHost({ config: config.imageHost, token: secret.value, request, logger });
  }
  if (!host) host = createImageHost({ config: { type: 'none' } });

  const screenshots = [];
  for (const shot of shots) {
    if (type === 'none') {
      screenshots.push({ path: shot.path, bytes: shot.bytes, local: true });
      continue;
    }
    const uploaded = await host.upload(shot.path);
    screenshots.push({
      path: shot.path,
      bytes: shot.bytes,
      url: uploaded.url,
      bbcode: uploaded.bbcode,
      local: false,
    });
  }

  let recognition = {};
  let recognitionWarning;
  if (typeof recognize === 'function') {
    try {
      recognition = (await recognize({ videoPath, mediaInfo, meta })) ?? {};
    } catch (err) {
      recognitionWarning = redact(err.message);
    }
  }

  const preparedMeta = {
    ...mergeRecognition(meta, recognition),
    mediaInfo,
    screenshots: screenshots.map((shot) => shot.url ?? shot.path),
  };
  if (outPath) await atomicWrite(outPath, `${JSON.stringify(preparedMeta, null, 2)}\n`);

  return {
    ok: true,
    video: basename(videoPath),
    mediaInfo,
    screenshots,
    metaPath: outPath,
    imageHost: type,
    recognition,
    recognitionWarning,
    meta: preparedMeta,
  };
}
