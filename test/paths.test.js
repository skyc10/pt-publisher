import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { assertSafeName, atomicWrite, expandHome, isPathInside, readJson } from '../src/core/paths.js';
import { withTempDir } from '../test-support/tmp.js';

test('isPathInside 接受子路径、拒绝 .. 穿越', () => {
  const base = join(tmpdir(), 'pt-work');
  assert.equal(isPathInside(join(base, 'private', 'foo'), base), true);
  assert.equal(isPathInside(base, base), true);
  assert.equal(isPathInside(join(base, '..', '..', 'etc'), base), false);
});

test('assertSafeName 拒绝路径分隔符与 ..', () => {
  assert.throws(() => assertSafeName('../evil'), /名称非法/);
  assert.throws(() => assertSafeName('/etc/passwd'), /名称非法/);
  assert.throws(() => assertSafeName('a/b'), /名称非法/);
  assert.equal(assertSafeName('a.b-c_1'), 'a.b-c_1');
});

test('atomicWrite 覆盖写入且不留半截文件', async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, 'state.json');
    await atomicWrite(file, '{"a":1}\n');
    assert.equal(await readFile(file, 'utf8'), '{"a":1}\n');
    await atomicWrite(file, '{"a":2}\n');
    assert.equal(await readFile(file, 'utf8'), '{"a":2}\n');
  });
});

test('expandHome 展开 ~', () => {
  assert.equal(expandHome('~'), homedir());
  assert.equal(resolve(expandHome('~/pt-publisher')), resolve(join(homedir(), 'pt-publisher')));
  assert.equal(expandHome('/abs/path'), '/abs/path');
});

test('readJson 对损坏 JSON 报错', async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, 'bad.json');
    await atomicWrite(file, '{bad');
    await assert.rejects(() => readJson(file), /JSON 解析失败/);
  });
});
