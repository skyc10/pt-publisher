import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { silentLogger } from '../src/core/logger.js';
import { createReelCore, projectStatus } from '../src/drivers/reelcore.js';
import { makeTorrent } from '../test-support/torrent.js';

const profile = JSON.parse(
  await readFile(fileURLToPath(new URL('../profiles/reelcore.example.json', import.meta.url)), 'utf8'),
);
const statusFixture = JSON.parse(
  await readFile(fileURLToPath(new URL('./fixtures/reelcore-status.json', import.meta.url)), 'utf8'),
);
const searchFixture = JSON.parse(
  await readFile(fileURLToPath(new URL('./fixtures/reelcore-search.json', import.meta.url)), 'utf8'),
);

const meta = {
  mediaId: 'rc9',
  releaseName: 'Test.Show.2024.1080p.BluRay.x265-TEST',
  mediaInfo: 'General\nVideo\nAudio\nSubtitle\nChapters\nMore',
  screenshots: ['https://img.example.com/1.jpg', 'https://img.example.com/2.jpg', 'https://img.example.com/3.jpg'],
};

function context(request) {
  return {
    siteId: 'my-reel',
    profile,
    baseUrl: 'https://www.example.com',
    apiBaseUrl: 'https://api.example.com',
    apiKey: 'test-key',
    request,
    logger: silentLogger(),
  };
}

test('plan 校验 mediaId/screenshots 并生成 3 步请求', async () => {
  const adapter = createReelCore(profile, { id: 'my-reel' });
  const out = await adapter.plan({ torrentBuffer: makeTorrent(), meta }, context(async () => ({ status: 200 })));
  assert.deepEqual(out.missing, []);
  assert.equal(out.steps.length, 3);
  assert.equal(out.steps[0].name, 'create');
});

test('plan 缺 screenshots 时进入 missing', async () => {
  const adapter = createReelCore(profile, { id: 'my-reel' });
  const out = await adapter.plan({ torrentBuffer: makeTorrent(), meta: { ...meta, screenshots: [] } }, context(async () => ({ status: 200 })));
  assert.ok(out.missing.some((item) => item.includes('screenshots')));
});

test('submit 依次执行 create → metadata → submit，并带 Idempotency-Key', async () => {
  const adapter = createReelCore(profile, { id: 'my-reel' });
  const calls = [];
  const responses = [
    { status: 201, json: { id: 'rc9', revision: 1 }, text: '', url: 'https://www.example.com/api/v1/automation/torrents' },
    { status: 200, json: { revision: 2 }, text: '', url: 'https://www.example.com/api/v1/automation/torrents/rc9/metadata' },
    { status: 200, json: {}, text: '', url: 'https://www.example.com/api/v1/automation/torrents/rc9/submit' },
  ];
  const out = await adapter.submit(
    { torrentBuffer: makeTorrent(), meta },
    context(async (url, options) => {
      calls.push({ url, ...options });
      return responses[calls.length - 1];
    }),
  );
  assert.equal(out.ok, true);
  assert.equal(out.torrentId, 'rc9');
  assert.equal(calls.length, 3);
  assert.equal(calls[0].headers['X-API-Key'], 'test-key');
  assert.equal(calls[0].headers['Content-Type'], 'application/x-bittorrent');
  assert.ok(calls[2].headers['Idempotency-Key']);
});

test('status 只返回精简字段，不泄漏 publisher/description', async () => {
  const adapter = createReelCore(profile, { id: 'my-reel' });
  const out = await adapter.status('43666', context(async () => ({ status: 200, json: statusFixture, text: '' })));
  assert.equal(out.status, 200);
  assert.equal(out.body.id, '43666');
  assert.equal(out.body.seeders, 1);
  assert.equal(out.body.publisher, undefined);
  assert.equal(out.body.description, undefined);
  assert.ok(Object.keys(out.body).length <= 10);
});

test('projectStatus 过滤 undefined 并保留关键字段', () => {
  const projected = projectStatus(statusFixture);
  assert.deepEqual(Object.keys(projected).sort(), [
    'downloadAllowed',
    'id',
    'leechers',
    'moderationReason',
    'publishedAt',
    'releaseName',
    'seeders',
    'sizeBytes',
    'status',
    'submittedAt',
  ]);
});

test('findExisting 映射搜索结果', async () => {
  const adapter = createReelCore(profile, { id: 'my-reel' });
  const hits = await adapter.findExisting('Test', context(async () => ({ status: 200, json: searchFixture, text: '' })));
  assert.equal(hits.length, 2);
  assert.deepEqual(hits[0], { id: '123', title: 'Test.Show.2024.1080p', size: 3149139725 });
});

test('downloadTorrent 先取 token 再下载 bencode', async () => {
  const adapter = createReelCore(profile, { id: 'my-reel' });
  const torrent = makeTorrent();
  const calls = [];
  const out = await adapter.downloadTorrent(
    'rc9',
    context(async (url) => {
      calls.push(url);
      if (calls.length === 1) return { status: 200, json: { data: 'https://dl.example.com/x.torrent' }, text: '' };
      return { status: 200, bytes: torrent, text: '' };
    }),
  );
  assert.equal(out.buffer.length, torrent.length);
  assert.equal(out.filename, 'my-reel_rc9.torrent');
});
