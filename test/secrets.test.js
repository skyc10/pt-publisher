import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { atomicWrite } from '../src/core/paths.js';
import { parseKeyValueSecret, qbCredentials, readSecret } from '../src/core/secrets.js';
import { withTempDir } from '../test-support/tmp.js';

test('readSecret 读取文件，qbCredentials 解析 KEY=VALUE', async () => {
  await withTempDir(async (dir) => {
    await atomicWrite(join(dir, 'qb-default'), 'QB_USER=admin\nQB_PASS=s3cret\n');
    const secret = await readSecret('qb-default', { secretsDir: dir });
    assert.equal(secret.value, 'QB_USER=admin\nQB_PASS=s3cret');
    assert.deepEqual(qbCredentials(secret.value), { username: 'admin', password: 's3cret' });
  });
});

test('环境变量覆盖文件', async () => {
  await withTempDir(async (dir) => {
    await atomicWrite(join(dir, 'qb-default'), 'file-pass');
    const secret = await readSecret('qb-default', {
      secretsDir: dir,
      env: { PT_SECRET_QB_DEFAULT: 'env-pass' },
    });
    assert.equal(secret.value, 'env-pass');
    assert.match(secret.source, /^env:/);
  });
});

test('缺少必填凭据抛错，可选时返回 undefined', async () => {
  await withTempDir(async (dir) => {
    await assert.rejects(() => readSecret('missing', { secretsDir: dir }), /缺少凭据文件/);
    assert.equal(await readSecret('missing', { secretsDir: dir, required: false }), undefined);
  });
});

test('非法 secret 名被拒绝', async () => {
  await withTempDir(async (dir) => {
    await assert.rejects(() => readSecret('../evil', { secretsDir: dir }), /名称非法/);
  });
});

test('单行密码也能作为 qB 凭据', () => {
  assert.equal(parseKeyValueSecret('plain-password'), undefined);
  assert.deepEqual(qbCredentials('plain-password'), { username: 'admin', password: 'plain-password' });
});
