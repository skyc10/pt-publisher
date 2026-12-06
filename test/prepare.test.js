import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { normalizeConfig } from '../src/core/config.js';
import { prepareRelease } from '../src/app/prepare.js';
import { withTempDir } from '../test-support/tmp.js';

function makeConfig(dir, imageHost = { type: 'none' }) {
  const result = normalizeConfig({
    version: 1,
    workDir: dir,
    secretsDir: join(dir, 'secrets'),
    sites: {
      'my-site': {
        profile: 'nexusphp.example',
        baseUrl: 'https://pt.example.com',
        auth: { type: 'none' },
      },
    },
    downloaders: {
      default: {
        type: 'qbittorrent',
        baseUrl: 'http://127.0.0.1:8080',
        secret: 'qb',
        savepath: '/data/media',
      },
    },
    imageHost,
    limits: { maxTorrentBytes: 1024 * 1024, maxContentBytes: 5000, requirePrivate: true },
  });
  assert.deepEqual(result.errors, []);
  return result.config;
}

async function makeVideo(dir) {
  const video = join(dir, 'movie.mkv');
  await writeFile(video, Buffer.alloc(1024));
  return video;
}

function fakeScreenshots() {
  return async (_video, outDir) => {
    await mkdir(outDir, { recursive: true });
    const shots = [];
    for (let index = 1; index <= 3; index += 1) {
      const path = join(outDir, `shot${index}.jpg`);
      await writeFile(path, Buffer.alloc(1024));
      shots.push({ path, bytes: 1024 });
    }
    return shots;
  };
}

test('prepare + imageHost=none 只生成本地截图，不联网', async () => {
  await withTempDir(async (dir) => {
    const config = makeConfig(dir);
    const video = await makeVideo(dir);
    const outPath = join(dir, 'meta.json');
    const out = await prepareRelease({
      videoPath: video,
      outPath,
      meta: { title: 'Test' },
      config,
      generateMediaInfo: async () => 'General\nComplete name : movie.mkv\nCodec: HEVC',
      generateScreenshots: fakeScreenshots(),
    });

    assert.equal(out.ok, true);
    assert.equal(out.imageHost, 'none');
    assert.equal(out.screenshots.length, 3);
    assert.ok(out.screenshots.every((shot) => shot.local === true));
    assert.ok(out.screenshots.every((shot) => shot.url === undefined));
    assert.ok(out.meta.screenshots.every((item) => item.endsWith('.jpg')));

    const meta = JSON.parse(await readFile(outPath, 'utf8'));
    assert.equal(meta.title, 'Test');
    assert.ok(meta.mediaInfo.includes('Complete name : movie.mkv'));
    assert.ok(!meta.mediaInfo.includes('/data/'));
  });
});

test('prepare + lsky 上传截图并写外链', async () => {
  await withTempDir(async (dir) => {
    const config = makeConfig(dir, { type: 'lsky', baseUrl: 'https://img.example.com', secret: 'lsky' });
    const video = await makeVideo(dir);
    const uploads = [];
    const imageHost = {
      type: 'lsky',
      async upload(path) {
        uploads.push(path);
        return { url: 'https://img.example.com/shot.jpg', bbcode: '[img]https://img.example.com/shot.jpg[/img]' };
      },
    };
    const out = await prepareRelease({
      videoPath: video,
      meta: {},
      config,
      imageHost,
      generateMediaInfo: async () => 'General\nComplete name : movie.mkv',
      generateScreenshots: fakeScreenshots(),
    });

    assert.equal(out.imageHost, 'lsky');
    assert.equal(uploads.length, 3);
    assert.ok(out.screenshots.every((shot) => shot.url === 'https://img.example.com/shot.jpg'));
    assert.ok(out.meta.screenshots.every((item) => item.startsWith('https://img.example.com/')));
  });
});

test('prepare recognize 预填 meta，失败时优雅降级', async () => {
  await withTempDir(async (dir) => {
    const config = makeConfig(dir);
    const video = await makeVideo(dir);
    const out = await prepareRelease({
      videoPath: video,
      meta: { title: '原片名' },
      config,
      generateMediaInfo: async () => 'General\nComplete name : movie.mkv',
      generateScreenshots: fakeScreenshots(),
      recognize: async () => ({ tmdbId: 123, title: '中文名', originalTitle: 'English Title', year: 2024 }),
    });
    assert.equal(out.meta.tmdbId, 123);
    assert.equal(out.meta.title, '原片名');
    assert.equal(out.meta.originalTitle, 'English Title');

    const degraded = await prepareRelease({
      videoPath: video,
      meta: { title: '原片名' },
      config,
      generateMediaInfo: async () => 'General\nComplete name : movie.mkv',
      generateScreenshots: fakeScreenshots(),
      recognize: async () => {
        throw new Error('mcp down');
      },
    });
    assert.equal(degraded.ok, true);
    assert.match(degraded.recognitionWarning, /mcp down/);
    assert.equal(degraded.meta.title, '原片名');
  });
});
