import test from 'node:test';
import assert from 'node:assert/strict';
import { QBittorrent } from '../src/downloaders/qbittorrent.js';
import { makeTorrent } from '../test-support/torrent.js';

function fakeQb({ loginText = 'Ok.', version = 'v4.6.0' } = {}) {
  const calls = [];
  const request = async (url, options = {}) => {
    calls.push({ url, ...options });
    if (url.endsWith('/api/v2/auth/login')) {
      return {
        status: 200,
        text: loginText,
        headers: { getSetCookie: () => ['SID=test; path=/'] },
        url,
      };
    }
    if (url.endsWith('/api/v2/app/version')) return { status: 200, text: version, url };
    if (url.endsWith('/api/v2/torrents/add')) return { status: 200, text: 'Ok.', url };
    if (url.includes('/api/v2/torrents/info')) {
      return { status: 200, json: [{ hash: 'abc', progress: 1, state: 'stalledUP' }], url };
    }
    if (url.includes('/api/v2/torrents/trackers')) {
      return { status: 200, json: [{ status: 2, msg: 'Working' }], url };
    }
    return { status: 404, text: 'not found', url };
  };
  return { calls, request };
}

test('qB 登录 + 版本读取', async () => {
  const fake = fakeQb();
  const client = new QBittorrent({ baseUrl: 'http://qb.local', password: 'pw', request: fake.request });
  const version = await client.version();
  assert.equal(version, 'v4.6.0');
  assert.equal(fake.calls[0].method, 'POST');
  assert.equal(fake.calls[1].headers.Cookie, 'SID=test');
});

test('qB 加种带 skip_checking=true', async () => {
  const fake = fakeQb();
  const client = new QBittorrent({ baseUrl: 'http://qb.local', password: 'pw', request: fake.request });
  await client.addTorrent({
    buffer: makeTorrent(),
    filename: 'x.torrent',
    savepath: '/data/media',
    category: 'pt',
  });
  const addCall = fake.calls.find((call) => call.url.endsWith('/api/v2/torrents/add'));
  assert.ok(addCall);
  assert.equal(addCall.body.get('skip_checking'), 'true');
  assert.equal(addCall.body.get('savepath'), '/data/media');
  assert.equal(addCall.body.get('category'), 'pt');
});

test('qB waitForSeeding 在 settle 窗口后返回 ok', async () => {
  const fake = fakeQb();
  const client = new QBittorrent({ baseUrl: 'http://qb.local', password: 'pw', request: fake.request });
  const result = await client.waitForSeeding('abc', { timeoutMs: 500, intervalMs: 10, settleMs: 20 });
  assert.equal(result.ok, true);
  assert.equal(result.torrent.state, 'stalledUP');
  assert.equal(result.trackers.length, 1);
});

test('qB 登录失败信息不含密码', async () => {
  const fake = fakeQb({ loginText: 'Fails.' });
  const client = new QBittorrent({ baseUrl: 'http://qb.local', password: 'super-secret-pw', request: fake.request });
  await assert.rejects(() => client.version(), (err) => {
    assert.match(err.message, /qB 登录失败/);
    assert.ok(!err.message.includes('super-secret-pw'));
    return true;
  });
});
