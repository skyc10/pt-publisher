import test from 'node:test';
import assert from 'node:assert/strict';
import { checkTorrentPolicy, resolveLimits } from '../src/core/policy.js';
import { parseTorrentBuffer } from '../src/core/torrent.js';
import { makeTorrent } from '../test-support/torrent.js';

test('策略通过：文件/内容/private 都在限制内', () => {
  const buffer = makeTorrent({ totalSize: 2000 });
  const torrent = parseTorrentBuffer(buffer);
  const result = checkTorrentPolicy({
    buffer,
    torrent,
    limits: { maxTorrentBytes: 1024 * 1024, maxContentBytes: 5000, requirePrivate: true },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
});

test('.torrent 文件超限被拦截', () => {
  const buffer = makeTorrent({ totalSize: 2000 });
  const torrent = parseTorrentBuffer(buffer);
  const result = checkTorrentPolicy({
    buffer,
    torrent,
    limits: { maxTorrentBytes: 10, maxContentBytes: 5000, requirePrivate: true },
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((item) => item.includes('.torrent 文件')));
});

test('种子内容超限被拦截', () => {
  const buffer = makeTorrent({ totalSize: 2000 });
  const torrent = parseTorrentBuffer(buffer);
  const result = checkTorrentPolicy({
    buffer,
    torrent,
    limits: { maxTorrentBytes: 1024 * 1024, maxContentBytes: 100, requirePrivate: true },
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((item) => item.includes('单种上限')));
});

test('非私有种子被拦截', () => {
  const buffer = makeTorrent({ totalSize: 2000, privateFlag: 0 });
  const torrent = parseTorrentBuffer(buffer);
  const result = checkTorrentPolicy({
    buffer,
    torrent,
    limits: { maxTorrentBytes: 1024 * 1024, maxContentBytes: 5000, requirePrivate: true },
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((item) => item.includes('private=1')));
});

test('profile.limits 覆盖 config.limits', () => {
  const limits = resolveLimits(
    { limits: { maxContentBytes: 100, maxTorrentBytes: 1000 } },
    { limits: { maxContentBytes: 200 } },
  );
  assert.equal(limits.maxContentBytes, 200);
  assert.equal(limits.maxTorrentBytes, 1000);
});
