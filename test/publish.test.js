import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { normalizeConfig } from '../src/core/config.js';
import { planSite, publishSite } from '../src/app/site.js';
import { QBittorrent } from '../src/downloaders/qbittorrent.js';
import { makeTorrent } from '../test-support/torrent.js';
import { withTempDir } from '../test-support/tmp.js';

const profile = JSON.parse(
  await readFile(fileURLToPath(new URL('../profiles/nexusphp.example.json', import.meta.url)), 'utf8'),
);

function makeConfig(dir, limits = {}) {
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
    limits: { maxTorrentBytes: 1024 * 1024, maxContentBytes: 5000, requirePrivate: true, ...limits },
  });
  assert.deepEqual(result.errors, []);
  return result.config;
}

function makeEntry(config, calls) {
  return {
    id: 'my-site',
    config: config.sites['my-site'],
    profile: { ...profile, auth: { type: 'none' }, limits: {} },
    adapter: {
      async plan() {
        calls.plan += 1;
        return { missing: [], steps: [] };
      },
      async submit() {
        calls.submit += 1;
        return { ok: true, torrentId: '123', url: 'https://pt.example.com/details.php?id=123' };
      },
      async downloadTorrent() {
        calls.download += 1;
        return { buffer: makeTorrent({ name: 'Re.Seed', totalSize: 2000 }), filename: 'reseed.torrent' };
      },
    },
  };
}

const meta = { categoryText: '动漫', title: 'Test', description: 'x', mediaInfo: 'General' };

test('planSite：策略通过时调用 adapter.plan', async () => {
  await withTempDir(async (dir) => {
    const config = makeConfig(dir);
    const torrentPath = join(dir, 'x.torrent');
    await writeFile(torrentPath, makeTorrent({ totalSize: 2000 }));
    const calls = { plan: 0, submit: 0, download: 0 };
    const entry = makeEntry(config, calls);
    const out = await planSite({ entry, config, env: {}, torrentPath, meta });
    assert.equal(out.ok, true);
    assert.equal(calls.plan, 1);
  });
});

test('planSite：内容超限时直接拦截，不调用 adapter.plan', async () => {
  await withTempDir(async (dir) => {
    const config = makeConfig(dir, { maxContentBytes: 100 });
    const torrentPath = join(dir, 'x.torrent');
    await writeFile(torrentPath, makeTorrent({ totalSize: 2000 }));
    const calls = { plan: 0, submit: 0, download: 0 };
    const entry = makeEntry(config, calls);
    const out = await planSite({ entry, config, env: {}, torrentPath, meta });
    assert.equal(out.ok, false);
    assert.ok(out.plan.missing.some((item) => item.includes('单种上限')));
    assert.equal(calls.plan, 0);
  });
});

test('publishSite：dryRun 只 plan，不 submit/不加种', async () => {
  await withTempDir(async (dir) => {
    const config = makeConfig(dir);
    const torrentPath = join(dir, 'x.torrent');
    await writeFile(torrentPath, makeTorrent({ totalSize: 2000 }));
    const calls = { plan: 0, submit: 0, download: 0 };
    const entry = makeEntry(config, calls);
    const out = await publishSite({ entry, config, env: {}, torrentPath, meta, dryRun: true, seed: true });
    assert.equal(out.ok, true);
    assert.equal(out.dryRun, true);
    assert.equal(calls.plan, 1);
    assert.equal(calls.submit, 0);
  });
});

test('publishSite：submit → 下载重签种 → qB skip_checking 回种 → 台账', async () => {
  await withTempDir(async (dir) => {
    const config = makeConfig(dir);
    const torrentPath = join(dir, 'x.torrent');
    await writeFile(torrentPath, makeTorrent({ totalSize: 2000 }));
    const calls = { plan: 0, submit: 0, download: 0 };
    const entry = makeEntry(config, calls);
    const added = [];
    const downloader = {
      cfg: { savepath: '/data/media' },
      async addTorrent(options) {
        added.push(options);
      },
      async waitForSeeding() {
        return { ok: true, torrent: { state: 'uploading', progress: 1 }, trackers: [] };
      },
    };

    const out = await publishSite({
      entry,
      config,
      env: {},
      torrentPath,
      meta,
      dryRun: false,
      seed: true,
      downloader,
    });

    assert.equal(out.ok, true);
    assert.equal(out.stage, 'submitted');
    assert.equal(calls.submit, 1);
    assert.equal(calls.download, 1);
    assert.equal(added.length, 1);
    assert.equal(added[0].skipChecking, true);
    assert.equal(added[0].savepath, '/data/media');
    assert.equal(out.seeding.ok, true);

    const ledger = JSON.parse(await readFile(join(dir, 'submitted.json'), 'utf8'));
    assert.equal(ledger.length, 1);
    assert.equal(ledger[0].site, 'my-site');
    assert.equal(ledger[0].torrentId, '123');
  });
});

test('publishSite：--no-seed 时跳过下载与加种', async () => {
  await withTempDir(async (dir) => {
    const config = makeConfig(dir);
    const torrentPath = join(dir, 'x.torrent');
    await writeFile(torrentPath, makeTorrent({ totalSize: 2000 }));
    const calls = { plan: 0, submit: 0, download: 0 };
    const entry = makeEntry(config, calls);
    const out = await publishSite({ entry, config, env: {}, torrentPath, meta, dryRun: false, seed: false });
    assert.equal(out.ok, true);
    assert.equal(out.seeding.skipped, true);
    assert.equal(calls.download, 0);
  });
});

test('publishSite：seed=true 但没有 downloader 时拒绝提交', async () => {
  await withTempDir(async (dir) => {
    const config = makeConfig(dir);
    const torrentPath = join(dir, 'x.torrent');
    await writeFile(torrentPath, makeTorrent({ totalSize: 2000 }));
    const calls = { plan: 0, submit: 0, download: 0 };
    const entry = makeEntry(config, calls);
    await assert.rejects(
      () => publishSite({ entry, config, env: {}, torrentPath, meta, dryRun: false, seed: true }),
      /未提供 downloader/,
    );
    assert.equal(calls.submit, 0);
  });
});

test('publishSite + 真实 QBittorrent 客户端（mock HTTP）', async () => {
  await withTempDir(async (dir) => {
    const config = makeConfig(dir);
    const torrentPath = join(dir, 'x.torrent');
    await writeFile(torrentPath, makeTorrent({ totalSize: 2000 }));
    const calls = { plan: 0, submit: 0, download: 0 };
    const entry = makeEntry(config, calls);
    const addCalls = [];
    const fakeRequest = async (url, options = {}) => {
      if (url.endsWith('/api/v2/auth/login')) {
        return { status: 200, text: 'Ok.', headers: { getSetCookie: () => ['SID=test; path=/'] }, url };
      }
      if (url.endsWith('/api/v2/torrents/add')) {
        addCalls.push(options);
        return { status: 200, text: 'Ok.', url };
      }
      if (url.includes('/api/v2/torrents/info')) {
        return { status: 200, json: [{ hash: 'h', progress: 1, state: 'stalledUP' }], url };
      }
      if (url.includes('/api/v2/torrents/trackers')) return { status: 200, json: [], url };
      return { status: 404, text: '', url };
    };
    const client = new QBittorrent({ baseUrl: 'http://qb.local', password: 'pw', request: fakeRequest });
    const downloader = {
      cfg: { savepath: '/data/media' },
      addTorrent: client.addTorrent.bind(client),
      waitForSeeding: (hash, opts) => client.waitForSeeding(hash, { ...opts, intervalMs: 10, settleMs: 20 }),
    };

    const out = await publishSite({ entry, config, env: {}, torrentPath, meta, dryRun: false, seed: true, downloader });
    assert.equal(out.ok, true);
    assert.equal(out.seeding.ok, true);
    assert.equal(addCalls.length, 1);
    assert.equal(addCalls[0].body.get('skip_checking'), 'true');
  });
});

test('publishSite: seeding failure keeps publish ok', async () => {
  await withTempDir(async (dir) => {
    const config = makeConfig(dir);
    const torrentPath = join(dir, 'x.torrent');
    await writeFile(torrentPath, makeTorrent({ totalSize: 2000 }));
    const calls = { plan: 0, submit: 0, download: 0 };
    const entry = makeEntry(config, calls);
    const downloader = {
      cfg: { savepath: '/data/media' },
      async addTorrent() {
        throw new Error('qB add failed');
      },
      async waitForSeeding() {
        return { ok: true };
      },
    };
    const out = await publishSite({ entry, config, env: {}, torrentPath, meta, dryRun: false, seed: true, downloader });
    assert.equal(out.ok, true);
    assert.equal(out.seeding.ok, false);
    assert.match(out.seeding.reason, /请勿重复发布/);
    const ledger = JSON.parse(await readFile(join(dir, 'submitted.json'), 'utf8'));
    assert.equal(ledger.length, 1);
  });
});
