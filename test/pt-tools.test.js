import test from 'node:test';
import assert from 'node:assert/strict';
import { startMcpServer } from '../test-support/mcp-server.js';
import {
  createPtToolsClient,
  isPtToolsEnabled,
  PtToolsClient,
} from '../src/integrations/pt-tools.js';

test('MCP JSON 响应：initialize 缓存 session，search_torrents 解析 content', async () => {
  const server = await startMcpServer({ mode: 'json', token: 'secret-token' });
  try {
    const client = new PtToolsClient({ url: server.url, token: 'secret-token', timeoutMs: 2000 });
    const init = await client.initialize();
    assert.equal(init.sessionId, 'sess-1');

    const hits = await client.searchTorrents({ keyword: 'Test', limit: 5 });
    assert.equal(hits[0].title, 'Test.Show.2024');

    const initCall = server.calls[0];
    assert.equal(initCall.headers.authorization, 'Bearer secret-token');
    assert.equal(initCall.headers.accept, 'application/json, text/event-stream');
    assert.match(initCall.headers['user-agent'], /^pt-publisher\//);

    const toolCall = server.calls.find((call) => call.payload?.method === 'tools/call');
    assert.equal(toolCall.headers['mcp-session-id'], 'sess-1');
    assert.deepEqual(toolCall.payload.params.arguments, { keyword: 'Test', limit: 5 });
  } finally {
    await server.close();
  }
});

test('MCP SSE 响应：data: 行也能解析', async () => {
  const server = await startMcpServer({ mode: 'sse', token: 'secret-token' });
  try {
    const client = new PtToolsClient({ url: server.url, token: 'secret-token', timeoutMs: 2000 });
    const stats = await client.getDownloaderStats({ downloaderId: 1 });
    assert.equal(stats.downloaders[0].name, 'mock-qb');
  } finally {
    await server.close();
  }
});

test('MCP 错误信息会脱敏 Bearer token', async () => {
  const server = await startMcpServer({ mode: 'json', token: 'super-secret-token' });
  try {
    const client = new PtToolsClient({ url: server.url, token: 'super-secret-token', timeoutMs: 2000 });
    await assert.rejects(
      () => client.callTool('error_tool', {}),
      (err) => {
        assert.match(err.message, /bad token/);
        assert.ok(!err.message.includes('super-secret-token'));
        return true;
      },
    );
  } finally {
    await server.close();
  }
});

test('createPtToolsClient：未启用返回 null，启用时从 env 读 token', async () => {
  assert.equal(isPtToolsEnabled({}), false);
  assert.equal(
    await createPtToolsClient({ config: { integrations: { ptTools: { enabled: false } } } }),
    null,
  );

  const config = {
    integrations: {
      ptTools: {
        enabled: true,
        url: 'https://pt-tools.example.com/mcp',
        tokenSecret: 'pt_tools_token',
        defaultDownloaderId: 2,
      },
    },
  };
  const client = await createPtToolsClient({
    config,
    env: { PT_SECRET_PT_TOOLS_TOKEN: 'env-token' },
  });
  assert.ok(client instanceof PtToolsClient);
  assert.equal(client.defaultDownloaderId, 2);
});
