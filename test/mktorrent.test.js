import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  buildMktorrentArgs,
  measurePath,
  pieceCountFor,
  runMktorrent,
  selectPieceLength,
} from '../src/media/mktorrent.js';
import { makeTorrent } from '../test-support/torrent.js';
import { withTempDir } from '../test-support/tmp.js';

test('piece length 自动选择：piece 数落在合理区间', () => {
  const oneGiB = 1024 ** 3;
  assert.equal(selectPieceLength(oneGiB), 18);
  assert.ok(pieceCountFor(oneGiB, 18) <= 8000);

  const tenGiB = 10 * 1024 ** 3;
  assert.equal(selectPieceLength(tenGiB), 21);
  assert.ok(pieceCountFor(tenGiB, 21) <= 8000);

  const hundredGiB = 100 * 1024 ** 3;
  assert.equal(selectPieceLength(hundredGiB), 24);
  assert.ok(pieceCountFor(hundredGiB, 24) <= 8000);
});

test('mktorrent 参数包含 -p、-l、-a、-o', () => {
  const args = buildMktorrentArgs({
    path: '/data/release',
    output: '/data/out.torrent',
    announce: 'https://tracker.example.com/announce',
    pieceLength: 21,
    threads: 2,
  });
  assert.deepEqual(args.slice(0, 6), ['-p', '-l', '21', '-a', 'https://tracker.example.com/announce', '-o']);
  assert.ok(args.includes('-t'));
  assert.equal(args.at(-1), '/data/release');
});

test('runMktorrent 生成 private=1 并返回摘要', async () => {
  await withTempDir(async (dir) => {
    const release = join(dir, 'release');
    await writeFile(join(dir, 'release'), 'x');
    const output = join(dir, 'out.torrent');
    const calls = [];
    const execFile = async (command, args) => {
      calls.push({ command, args });
      const outIndex = args.indexOf('-o') + 1;
      await writeFile(args[outIndex], makeTorrent({ name: 'release', totalSize: 1, privateFlag: 1 }));
      return { stdout: '', stderr: '' };
    };

    const result = await runMktorrent({
      path: join(dir, 'release'),
      output,
      announce: 'https://tracker.example.com/announce',
      execFile,
    });

    assert.equal(result.ok, true);
    assert.equal(result.privateFlag, true);
    assert.equal(result.pieceCount, 1);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].command, 'mktorrent');
    assert.ok(calls[0].args.includes('-p'));
    assert.ok(calls[0].args.includes('-l'));
  });
});

test('measurePath 递归统计目录', async () => {
  await withTempDir(async (dir) => {
    await writeFile(join(dir, 'a.mkv'), Buffer.alloc(100));
    await writeFile(join(dir, 'b.mkv'), Buffer.alloc(200));
    assert.equal(await measurePath(dir), 300);
  });
});

test('非法 piece length 被拒绝', async () => {
  await withTempDir(async (dir) => {
    await writeFile(join(dir, 'release'), 'x');
    await assert.rejects(
      () => runMktorrent({ path: join(dir, 'release'), output: join(dir, 'out.torrent'), announce: 'https://tracker.example.com/announce', pieceLength: 99 }),
      /18–25/,
    );
  });
});
