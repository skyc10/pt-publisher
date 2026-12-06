import http from 'node:http';

const TOOL_RESULTS = {
  get_downloader_stats: { downloaders: [{ id: 1, name: 'mock-qb' }] },
  search_torrents: [{ id: 1, title: 'Test.Show.2024', site: 'mock', seeders: 10 }],
  push_torrent: { ok: true, downloader_id: 1, hash: 'abc' },
  list_downloader_torrents: [{ hash: 'abc', name: 'Test.Show.2024', progress: 1 }],
  recognize_media: {
    tmdb_id: 123,
    title: '中文名',
    original_title: 'English Title',
    year: 2024,
    season: 1,
    episode: 2,
    resolution: '1080p',
    codec: 'HEVC',
    group: 'TEST',
  },
  preview_media_organize: { ok: true, preview: true },
  organize_media: { ok: true, moved: true },
};

/**
 * 本地 mock MCP Streamable HTTP server。
 * mode: 'json' | 'sse'
 */
export async function startMcpServer({ mode = 'json', token = 'test-token' } = {}) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    let payload;
    try {
      payload = JSON.parse(raw);
    } catch {
      payload = undefined;
    }
    calls.push({ headers: req.headers, payload });

    if (req.method !== 'POST' || !payload) {
      res.statusCode = 400;
      res.end('bad request');
      return;
    }

    const send = (body, { sse = mode === 'sse' } = {}) => {
      const text = JSON.stringify(body);
      if (sse) {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Mcp-Session-Id': 'sess-1',
        });
        res.end(`event: message\ndata: ${text}\n\n`);
      } else {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Mcp-Session-Id': 'sess-1',
        });
        res.end(text);
      }
    };

    if (payload.method === 'initialize') {
      send({
        jsonrpc: '2.0',
        id: payload.id,
        result: {
          protocolVersion: '2025-03-26',
          capabilities: { tools: {} },
          serverInfo: { name: 'mock-pt-tools', version: '0.0.0' },
        },
      });
      return;
    }

    if (payload.method === 'notifications/initialized') {
      res.writeHead(202, { 'Mcp-Session-Id': 'sess-1' });
      res.end();
      return;
    }

    if (payload.method === 'tools/call') {
      const name = payload.params?.name;
      if (name === 'error_tool') {
        send(
          {
            jsonrpc: '2.0',
            id: payload.id,
            error: { code: -32000, message: `bad token ${token}` },
          },
          { sse: mode === 'sse' },
        );
        return;
      }
      const value = TOOL_RESULTS[name] ?? { ok: true };
      send(
        {
          jsonrpc: '2.0',
          id: payload.id,
          result: { content: [{ type: 'text', text: JSON.stringify(value) }] },
        },
        { sse: mode === 'sse' },
      );
      return;
    }

    send({ jsonrpc: '2.0', id: payload.id, result: {} });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    calls,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
