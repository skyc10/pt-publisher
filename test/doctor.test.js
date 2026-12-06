import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { normalizeConfig } from '../src/core/config.js';
import { runDoctor } from '../src/doctor.js';
import { withTempDir } from '../test-support/tmp.js';

function makeConfig(dir) {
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
        secret: 'qb-default',
        savepath: '/data/media',
      },
    },
  });
  assert.deepEqual(result.errors, []);
  return result;
}

function fakeRequest({ loginText = 'Ok.' } = {}) {
  return async (url) => {
    if (url.endsWith('/api/v2/auth/login')) {
      return {
        status: 200,
        text: loginText,
        headers: { getSetCookie: () => ['SID=test; path=/'] },
        url,
      };
    }
    if (url.endsWith('/api/v2/app/version')) return { status: 200, text: 'v4.6.0', url };
    if (url.includes('/torrents.php')) return { status: 200, text: '<html>torrents.php search results</html>', url };
    return { status: 404, text: '', url };
  };
}

function fakeExecFile() {
  return async (command) => {
    if (command === 'mktorrent') {
      const error = new Error('exit 1');
      error.stdout = 'Usage: mktorrent [options] <tracker> <file/directory>';
      throw error;
    }
    return { stdout: `${command} version 1.0`, stderr: '' };
  };
}

test('doctor 全部通过且不输出凭据', async () => {
  await withTempDir(async (dir) => {
    const configResult = makeConfig(dir);
    const report = await runDoctor({
      configResult,
      env: { PT_SECRET_QB_DEFAULT: 'super-secret-pw' },
      request: fakeRequest(),
      execFile: fakeExecFile(),
      workDir: dir,
    });

    assert.equal(report.ok, true);
    assert.ok(report.checks.every((check) => check.status === 'ok'));
    assert.equal(report.checks.find((check) => check.id === 'qb-default').detail, 'v4.6.0');

    const serialized = JSON.stringify(report);
    assert.ok(!serialized.includes('super-secret-pw'));
    assert.ok(!serialized.includes('SID=test'));
  });
});

test('doctor 在 qB 登录失败时给出 fail，且不回显密码', async () => {
  await withTempDir(async (dir) => {
    const configResult = makeConfig(dir);
    const report = await runDoctor({
      configResult,
      env: { PT_SECRET_QB_DEFAULT: 'super-secret-pw' },
      request: fakeRequest({ loginText: 'Fails.' }),
      execFile: fakeExecFile(),
      workDir: dir,
    });

    assert.equal(report.ok, false);
    const qb = report.checks.find((check) => check.id === 'qb-default');
    assert.equal(qb.status, 'fail');
    assert.ok(!JSON.stringify(report).includes('super-secret-pw'));
  });
});
