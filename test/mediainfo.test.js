import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  buildScreenshotArgs,
  findLargestVideo,
  genScreenshots,
  scrubMediaInfo,
} from '../src/media/mediainfo.js';
import { withTempDir } from '../test-support/tmp.js';

test('MediaInfo 的 Complete name/Folder name 不泄露本地路径', () => {
  const text = [
    'General',
    'Complete name : /data/media/Test/Movie/movie.mkv',
    'Folder name : /data/media/Test/Movie',
    'File name : movie.mkv',
    'Video',
    'Codec: HEVC',
  ].join('\n');
  const out = scrubMediaInfo(text, '/data/media/Test/Movie/movie.mkv');
  assert.ok(!out.includes('/data/media'));
  assert.ok(out.includes('Complete name : movie.mkv'));
  assert.ok(out.includes('Folder name : .'));
  assert.ok(out.includes('Codec: HEVC'));
});

test('ffmpeg 截图参数包含 -nostdin', () => {
  const args = buildScreenshotArgs({
    videoPath: '/data/video.mkv',
    outPath: '/data/shot1.jpg',
    seconds: 12,
    width: 1920,
  });
  assert.equal(args[0], '-nostdin');
  assert.equal(args.at(-1), '/data/shot1.jpg');
});

test('genScreenshots 生成 3 张 JPG，且命令带 -nostdin', async () => {
  await withTempDir(async (dir) => {
    const calls = [];
    const execFile = async (command, args) => {
      calls.push({ command, args });
      if (command === 'ffprobe') return { stdout: '100\n', stderr: '' };
      const outPath = args.at(-1);
      await writeFile(outPath, Buffer.alloc(1024));
      return { stdout: '', stderr: '' };
    };

    const shots = await genScreenshots('/data/video.mkv', join(dir, 'shots'), {
      execFile,
      count: 3,
      maxBytes: 2 * 1024 * 1024,
    });

    assert.equal(shots.length, 3);
    for (const shot of shots) {
      assert.ok(shot.bytes > 0);
      assert.ok((await readFile(shot.path)).length > 0);
    }
    const ffmpegCalls = calls.filter((call) => call.command === 'ffmpeg');
    assert.equal(ffmpegCalls.length, 3);
    assert.ok(ffmpegCalls.every((call) => call.args[0] === '-nostdin'));
  });
});

test('findLargestVideo 选择体积最大的视频', async () => {
  await withTempDir(async (dir) => {
    await mkdir(join(dir, 'sub'));
    await writeFile(join(dir, 'small.mkv'), Buffer.alloc(10));
    await writeFile(join(dir, 'sub', 'large.mp4'), Buffer.alloc(100));
    await writeFile(join(dir, 'note.txt'), 'ignore');
    const found = await findLargestVideo(dir);
    assert.equal(found.size, 100);
    assert.ok(found.path.endsWith('large.mp4'));
  });
});

test('genScreenshots 超过 2MB 时自动提高 -q:v 重编码', async () => {
  await withTempDir(async (dir) => {
    const calls = [];
    const execFile = async (command, args) => {
      calls.push({ command, args });
      if (command === 'ffprobe') return { stdout: '100\n', stderr: '' };
      const quality = Number(args[args.indexOf('-q:v') + 1]);
      await writeFile(args.at(-1), Buffer.alloc(quality === 2 ? 3 * 1024 * 1024 : 1024 * 1024));
      return { stdout: '', stderr: '' };
    };
    const shots = await genScreenshots('/data/video.mkv', join(dir, 'shots'), {
      execFile,
      count: 1,
      maxBytes: 2 * 1024 * 1024,
    });
    assert.equal(shots.length, 1);
    assert.equal(shots[0].bytes, 1024 * 1024);
    assert.equal(calls.filter((call) => call.command === 'ffmpeg').length, 2);
  });
});
