import test from 'node:test';
import assert from 'node:assert/strict';
import { organizeAfterPublish } from '../src/app/organize.js';
import { startMcpServer } from '../test-support/mcp-server.js';

test('organizeAfterPublish：启用 ptTools 时调用 organize_media', async () => {
  const server = await startMcpServer({ mode: 'json', token: 'secret-token' });
  try {
    const config = {
      secretsDir: '/tmp',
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
    const result = await organizeAfterPublish({
      config,
      hash: 'abc',
      env: { PT_SECRET_PT_TOOLS_TOKEN: 'secret-token' },
    });
    assert.equal(result.ok, true);
    assert.equal(result.result.moved, true);

    const call = server.calls.find((item) => item.payload?.params?.name === 'organize_media');
    assert.equal(call.payload.params.arguments.confirm, true);
    assert.ok(!JSON.stringify(result).includes('secret-token'));
  } finally {
    await server.close();
  }
});

test('organizeAfterPublish：未启用时返回 skipped，不影响发布成功', async () => {
  const result = await organizeAfterPublish({
    config: { integrations: { ptTools: { enabled: false } } },
    hash: 'abc',
  });
  assert.equal(result.ok, false);
  assert.equal(result.skipped, true);
});
