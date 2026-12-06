import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { atomicWrite } from '../src/core/paths.js';
import {
  exportLedger,
  findLedgerHits,
  loadLedger,
  loadLedgerWithStatus,
  recordSubmission,
  removeLedgerEntry,
} from '../src/core/ledger.js';
import { similarity } from '../src/core/match.js';
import { withTempDir } from '../test-support/tmp.js';

test('台账记录、同站同 id 覆盖、删除', async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, 'submitted.json');
    await recordSubmission(file, { site: 's', torrentId: '1', torrentName: 'A', totalSize: 100, infoHash: 'h1' });
    let entries = await loadLedger(file);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].status, 'submitted');

    await recordSubmission(file, { site: 's', torrentId: '1', torrentName: 'A2', totalSize: 100, infoHash: 'h1' });
    entries = await loadLedger(file);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].torrentName, 'A2');

    await recordSubmission(file, { site: 's', torrentId: '2', torrentName: 'B', totalSize: 200, infoHash: 'h2' });
    assert.equal((await loadLedger(file)).length, 2);

    assert.equal(await removeLedgerEntry(file, 's', '1'), 1);
    assert.equal((await loadLedger(file)).length, 1);
  });
});

test('台账损坏时返回 warning，不静默当空', async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, 'submitted.json');
    await atomicWrite(file, '{bad');
    const result = await loadLedgerWithStatus(file);
    assert.deepEqual(result.entries, []);
    assert.match(result.warning, /台账损坏/);
  });
});

test('导出台账带时间戳文件', async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, 'submitted.json');
    await recordSubmission(file, { site: 's', torrentId: '1', torrentName: 'A', totalSize: 100, infoHash: 'h1' });
    const out = await exportLedger(file, join(dir, 'exports'));
    assert.equal(out.count, 1);
    const data = JSON.parse(await readFile(out.path, 'utf8'));
    assert.equal(data.length, 1);
  });
});

test('findLedgerHits 优先 infoHash，其次大小+片名', () => {
  const list = [
    { site: 's', torrentId: '1', torrentName: 'Test.Show.2024', totalSize: 100, infoHash: 'h1' },
    { site: 's', torrentId: '2', torrentName: 'Other.Show.2024', totalSize: 200, infoHash: 'h2' },
  ];
  const byHash = findLedgerHits(list, 's', { infoHash: 'h1', totalSize: 999, name: 'X' }, similarity);
  assert.equal(byHash.length, 1);
  assert.equal(byHash[0].torrentId, '1');

  const byName = findLedgerHits(list, 's', { infoHash: 'nope', totalSize: 200, name: 'Other.Show.2024' }, similarity);
  assert.equal(byName.length, 1);
  assert.equal(byName[0].torrentId, '2');
});
