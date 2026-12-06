import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { loadConfig, normalizeConfig } from '../src/core/config.js';
import { ConfigError } from '../src/core/errors.js';
import { withTempDir } from '../test-support/tmp.js';

const EXAMPLE = JSON.parse(await readFile(fileURLToPath(new URL('../config.example.json', import.meta.url)), 'utf8'));

const minimal = (workDir = '/tmp/pt-work') => ({
  version: 1,
  workDir,
  sites: {
    a: { profile: 'nexusphp.example', baseUrl: 'https://pt.example.com' },
  },
  downloaders: {
    default: {
      type: 'qbittorrent',
      baseUrl: 'http://127.0.0.1:8080',
      secret: 'qb',
      savepath: '/tmp/media',
    },
  },
});

test('config.example.json 通过校验', () => {
  const result = normalizeConfig(structuredClone(EXAMPLE));
  assert.deepEqual(result.errors, []);
});

test('缺少 sites / downloaders 会报错', () => {
  const result = normalizeConfig({ version: 1, sites: {}, downloaders: {} });
  assert.ok(result.errors.some((item) => item.includes('sites 至少需要一个站点')));
  assert.ok(result.errors.some((item) => item.includes('downloaders 至少需要一个下载器')));
});

test('非法 baseUrl 与非法 secret 名会报错', () => {
  const badUrl = structuredClone(EXAMPLE);
  badUrl.sites['my-site'].baseUrl = 'not-a-url';
  assert.ok(normalizeConfig(badUrl).errors.some((item) => item.includes('baseUrl')));

  const badSecret = structuredClone(EXAMPLE);
  badSecret.sites['my-site'].auth.secret = '../evil';
  assert.ok(normalizeConfig(badSecret).errors.some((item) => item.includes('auth.secret')));
});

test('未知顶层字段只警告', () => {
  const result = normalizeConfig({ ...structuredClone(EXAMPLE), unknownKey: true });
  assert.ok(result.warnings.some((item) => item.includes('unknownKey')));
});

test('loadConfig 优先使用 PT_PUBLISHER_CONFIG', async () => {
  await withTempDir(async (dir) => {
    const a = join(dir, 'a.json');
    const b = join(dir, 'b.json');
    const { atomicWrite } = await import('../src/core/paths.js');
    await atomicWrite(a, JSON.stringify(minimal('/tmp/a')));
    await atomicWrite(b, JSON.stringify(minimal('/tmp/b')));
    const result = await loadConfig({ cwd: dir, env: { PT_PUBLISHER_CONFIG: b } });
    assert.equal(result.file, b);
    assert.equal(result.config.workDir, '/tmp/b');
  });
});

test('loadConfig 回退到当前目录的 pt-publisher.config.json', async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, 'pt-publisher.config.json');
    const { atomicWrite } = await import('../src/core/paths.js');
    await atomicWrite(file, JSON.stringify(minimal('/tmp/cwd')));
    const result = await loadConfig({ cwd: dir, env: {} });
    assert.equal(result.file, file);
    assert.equal(result.config.workDir, '/tmp/cwd');
  });
});

test('找不到配置时抛 ConfigError', async () => {
  await withTempDir(async (dir) => {
    await assert.rejects(() => loadConfig({ cwd: join(dir, 'missing'), env: {} }), ConfigError);
  });
});

test('limits 非法值会报错', () => {
  const badBytes = structuredClone(EXAMPLE);
  badBytes.limits.maxTorrentBytes = -1;
  assert.ok(normalizeConfig(badBytes).errors.some((item) => item.includes('maxTorrentBytes')));

  const badPrivate = structuredClone(EXAMPLE);
  badPrivate.limits.requirePrivate = 'yes';
  assert.ok(normalizeConfig(badPrivate).errors.some((item) => item.includes('requirePrivate')));
});

test('integrations.ptTools：未启用允许占位，启用时校验 url/token', () => {
  const disabled = structuredClone(EXAMPLE);
  disabled.integrations.ptTools.enabled = false;
  assert.deepEqual(normalizeConfig(disabled).errors, []);

  const missing = structuredClone(EXAMPLE);
  missing.integrations.ptTools.enabled = true;
  missing.integrations.ptTools.url = '';
  missing.integrations.ptTools.tokenSecret = '';
  const errors = normalizeConfig(missing).errors;
  assert.ok(errors.some((item) => item.includes('ptTools.url')));
  assert.ok(errors.some((item) => item.includes('ptTools.tokenSecret')));
});
