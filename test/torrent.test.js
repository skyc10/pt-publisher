import test from 'node:test';
import assert from 'node:assert/strict';
import { decode } from '../src/core/bencode.js';
import {
  compareTorrentFiles,
  formatSize,
  listTorrentFiles,
  parseSizeText,
  parseTorrentBuffer,
  publicTorrent,
} from '../src/core/torrent.js';
import { makeTorrent } from '../test-support/torrent.js';

test('解析多文件种子：infoHash、大小、文件清单', () => {
  const buffer = makeTorrent({ name: 'Test.Release.2024', totalSize: 3149139725, fileCount: 3 });
  const parsed = parseTorrentBuffer(buffer);
  assert.equal(parsed.name, 'Test.Release.2024');
  assert.equal(parsed.infoHash.length, 40);
  assert.equal(parsed.totalSize, 3149139725);
  assert.equal(parsed.fileCount, 3);
  assert.equal(parsed.privateFlag, true);
  assert.equal(parsed.announce.includes('passkey='), true);

  const files = listTorrentFiles(buffer);
  assert.equal(files.length, 3);
  assert.equal(files[0].path, 'Test.Release.2024/part1.mkv');
});

test('publicTorrent 剔除 announce 与 announce-list', () => {
  const parsed = parseTorrentBuffer(makeTorrent());
  const safe = publicTorrent(parsed);
  assert.equal(safe.announce, undefined);
  assert.equal(safe.announceList, undefined);
  assert.equal(safe.infoHash, parsed.infoHash);
});

test('compareTorrentFiles 比对大小与文件清单', () => {
  const buffer = makeTorrent({ totalSize: 3000, fileCount: 3 });
  const parsed = parseTorrentBuffer(buffer);
  const local = { totalSize: parsed.totalSize, files: listTorrentFiles(buffer) };
  assert.equal(compareTorrentFiles(buffer, local).ok, true);
  assert.equal(compareTorrentFiles(buffer, { ...local, totalSize: 3001 }).ok, false);
});

test('parseSizeText 返回四舍五入窗口', () => {
  const window = parseSizeText('2.93 GB');
  assert.ok(window);
  assert.ok(window.lo < window.bytes && window.bytes < window.hi);
  assert.equal(formatSize(1024 ** 3), '1.00 GB');
});

test('bencode 嵌套超过 maxDepth 时报错', () => {
  const deep = Buffer.from(`${'l'.repeat(20)}${'e'.repeat(20)}`);
  assert.throws(() => decode(deep, { maxDepth: 5 }), /嵌套超过/);
});
