import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { atomicWrite } from '../src/core/paths.js';
import { loadProfiles, resolveProfile, validateProfile } from '../src/drivers/profile.js';
import { withTempDir } from '../test-support/tmp.js';

const BUILTIN = fileURLToPath(new URL('../profiles', import.meta.url));

test('加载内置 profile 示例', async () => {
  const loaded = await loadProfiles({ builtinDir: BUILTIN });
  assert.deepEqual(loaded.errors, []);
  assert.ok(loaded.profiles.has('nexusphp.example'));
  assert.ok(loaded.profiles.has('reelcore.example'));
  assert.equal(resolveProfile('nexusphp.example', loaded.profiles).driver, 'nexusphp');
});

test('用户目录覆盖同名 profile 并给出警告', async () => {
  await withTempDir(async (dir) => {
    await atomicWrite(
      join(dir, 'nexusphp.example.json'),
      JSON.stringify({
        id: 'nexusphp.example',
        driver: 'nexusphp',
        baseUrl: 'https://override.example',
        auth: { type: 'cookie', secret: 'site-cookie' },
        endpoints: { form: '/upload.php', upload: '/takeupload.php', search: '/torrents.php?search={q}', download: '/download.php?id={id}' },
        form: {
          category: { select: '#browsecat' },
          fields: { title: 'name', description: 'descr', file: 'file' },
        },
      }),
    );
    const loaded = await loadProfiles({ builtinDir: BUILTIN, userDir: dir });
    assert.equal(loaded.profiles.get('nexusphp.example').baseUrl, 'https://override.example');
    assert.ok(loaded.warnings.some((item) => item.includes('被覆盖')));
  });
});

test('非法 driver 被收集为错误', async () => {
  await withTempDir(async (dir) => {
    await atomicWrite(join(dir, 'bad.json'), JSON.stringify({ id: 'bad', driver: 'nope', baseUrl: 'https://x.example' }));
    const loaded = await loadProfiles({ builtinDir: BUILTIN, extraDirs: [dir] });
    assert.ok(loaded.errors.some((item) => item.includes('driver')));
  });
});

test('缺少 endpoints 的 profile 校验失败', () => {
  const result = validateProfile({
    id: 'x',
    driver: 'nexusphp',
    baseUrl: 'https://x.example',
    auth: { type: 'cookie', secret: 's' },
    capabilities: ['upload'],
    endpoints: {},
    form: {},
  });
  assert.ok(result.errors.some((item) => item.includes('endpoints.form')));
});
