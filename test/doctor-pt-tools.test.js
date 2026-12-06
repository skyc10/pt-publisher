import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { checkPtTools, checkSecrets } from '../src/doctor.js';
import { startMcpServer } from '../test-support/mcp-server.js';
import { withTempDir } from '../test-support/tmp.js';

test('doctor：ptTools 启用时只读探活，不回显 token', async () => {
  const server = await startMcpServer({ mode: 'json', token: 'secret-token' });
  await withTempDir(async (dir) => {
    const config = {
      secretsDir: join(dir, 'secrets'),
      integrations: {
        ptTools: {
          enabled: true,
          url: server.url,
          tokenSecret: 'pt_tools_token',
          defaultDownloaderId: 1,
          timeoutMs: 2000,
        },
      },
    };
    const checks = [];
    await checkPtTools(checks, {
      config,
      secretsDir: config.secretsDir,
      env: { PT_SECRET_PT_TOOLS_TOKEN: 'secret-token' },
      request: undefined,
      logger: undefined,
    });
    assert.equal(checks.length, 1);
    assert.equal(checks[0].id, 'pt-tools');
    assert.equal(checks[0].status, 'ok');
    assert.ok(!JSON.stringify(checks).includes('secret-token'));

    const secretChecks = [];
    await checkSecrets(secretChecks, {
      config,
      secretsDir: config.secretsDir,
      env: { PT_SECRET_PT_TOOLS_TOKEN: 'secret-token' },
    });
    const ptSecret = secretChecks.find((check) => check.id === 'secret-pt-tools');
    assert.ok(ptSecret);
    assert.equal(ptSecret.status, 'ok');
    assert.ok(!JSON.stringify(secretChecks).includes('secret-token'));
  });
  await server.close();
});

test('doctor：ptTools 未启用时不增加检查项', async () => {
  const checks = [];
  await checkPtTools(checks, {
    config: { integrations: { ptTools: { enabled: false } } },
    secretsDir: '/tmp',
    env: {},
  });
  assert.deepEqual(checks, []);
});
