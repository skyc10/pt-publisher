import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { main } from '../src/cli/index.js';
import { startMcpServer } from '../test-support/mcp-server.js';
import { withTempDir } from '../test-support/tmp.js';

function capture() {
  const chunks = [];
  return { stream: { write: (value) => chunks.push(String(value)) }, text: () => chunks.join('') };
}

async function writeConfig(dir, mcpUrl) {
  const file = join(dir, 'config.json');
  await writeFile(
    file,
    JSON.stringify({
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
          secret: 'qb',
          savepath: '/data/media',
        },
      },
      integrations: {
        ptTools: {
          enabled: true,
          url: mcpUrl,
          tokenSecret: 'pt_tools_token',
          defaultDownloaderId: 1,
          timeoutMs: 2000,
        },
      },
      limits: { maxTorrentBytes: 1024 * 1024, maxContentBytes: 5000, requirePrivate: true },
    }),
  );
  return file;
}

test('CLI search 走 pt-tools MCP', async () => {
  const server = await startMcpServer({ mode: 'json', token: 'secret-token' });
  await withTempDir(async (dir) => {
    const config = await writeConfig(dir, server.url);
    const stdout = capture();
    const stderr = capture();
    const code = await main(['search', 'Test', '--config', config], {
      stdout: stdout.stream,
      stderr: stderr.stream,
      env: { PT_SECRET_PT_TOOLS_TOKEN: 'secret-token' },
    });
    assert.equal(code, 0);
    const data = JSON.parse(stdout.text());
    assert.equal(data.ok, true);
    assert.equal(data.result[0].title, 'Test.Show.2024');
    assert.ok(!stdout.text().includes('secret-token'));
  });
  await server.close();
});

test('CLI grab 默认 confirm=false，--yes 才 confirm=true', async () => {
  const server = await startMcpServer({ mode: 'json', token: 'secret-token' });
  await withTempDir(async (dir) => {
    const config = await writeConfig(dir, server.url);
    const env = { PT_SECRET_PT_TOOLS_TOKEN: 'secret-token' };

    const previewOut = capture();
    const previewErr = capture();
    const previewCode = await main(
      ['grab', '--site', 'mock', '--torrent-id', '1', '--config', config],
      { stdout: previewOut.stream, stderr: previewErr.stream, env },
    );
    assert.equal(previewCode, 0);
    const preview = JSON.parse(previewOut.text());
    assert.equal(preview.confirm, false);

    const executeOut = capture();
    const executeErr = capture();
    const executeCode = await main(
      ['grab', '--site', 'mock', '--torrent-id', '1', '--config', config, '--yes'],
      { stdout: executeOut.stream, stderr: executeErr.stream, env },
    );
    assert.equal(executeCode, 0);
    assert.equal(JSON.parse(executeOut.text()).confirm, true);

    const grabCalls = server.calls.filter((call) => call.payload?.params?.name === 'push_torrent');
    assert.equal(grabCalls.length, 2);
    assert.equal(grabCalls[0].payload.params.arguments.confirm, false);
    assert.equal(grabCalls[1].payload.params.arguments.confirm, true);
  });
  await server.close();
});

test('CLI organize 默认 preview，--yes 才 organize_media', async () => {
  const server = await startMcpServer({ mode: 'sse', token: 'secret-token' });
  await withTempDir(async (dir) => {
    const config = await writeConfig(dir, server.url);
    const env = { PT_SECRET_PT_TOOLS_TOKEN: 'secret-token' };

    const previewOut = capture();
    const previewErr = capture();
    const previewCode = await main(['organize', '--hash', 'abc', '--config', config], {
      stdout: previewOut.stream,
      stderr: previewErr.stream,
      env,
    });
    assert.equal(previewCode, 0);
    assert.equal(JSON.parse(previewOut.text()).mode, 'preview');

    const executeOut = capture();
    const executeErr = capture();
    const executeCode = await main(['organize', '--hash', 'abc', '--config', config, '--yes'], {
      stdout: executeOut.stream,
      stderr: executeErr.stream,
      env,
    });
    assert.equal(executeCode, 0);
    assert.equal(JSON.parse(executeOut.text()).mode, 'execute');

    const names = server.calls.filter((call) => call.payload?.method === 'tools/call').map((call) => call.payload.params.name);
    assert.deepEqual(names, ['preview_media_organize', 'organize_media']);
  });
  await server.close();
});
