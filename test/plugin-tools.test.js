import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTools, toJson } from '../src/plugin/tools.js';
import { startMcpServer } from '../test-support/mcp-server.js';
import { makeTorrent } from '../test-support/torrent.js';
import { withTempDir } from '../test-support/tmp.js';

function assertNoUndefined(value, path = 'root') {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoUndefined(item, `${path}[${index}]`));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      assert.notEqual(item, undefined, `${path}.${key} 是 undefined`);
      assertNoUndefined(item, `${path}.${key}`);
    }
  }
}

async function writeConfig(dir, limits, ptToolsUrl) {
  const file = join(dir, 'config.json');
  await writeFile(
    file,
    JSON.stringify({
      version: 1,
      workDir: dir,
      secretsDir: join(dir, 'secrets'),
      sites: {
        'my-site': {
          profile: 'reelcore.example',
          baseUrl: 'https://www.example.com',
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
      limits,
      make: { announce: 'https://tracker.example.com/announce', pieceLength: 0, threads: 1 },
      ...(ptToolsUrl
        ? {
            integrations: {
              ptTools: {
                enabled: true,
                url: ptToolsUrl,
                tokenSecret: 'pt_tools_token',
                defaultDownloaderId: 1,
                timeoutMs: 2000,
              },
            },
          }
        : {}),
    }),
  );
  return file;
}

const meta = { mediaId: 'rc1', releaseName: 'Test', mediaInfo: 'General', screenshots: ['1', '2', '3'] };

test('toJson 丢弃 undefined 键', () => {
  assert.deepEqual(toJson({ a: undefined, b: 1, c: null }), { b: 1, c: null });
});

test('pt_scan 返回精简结果，不包含 passkey 值', async () => {
  await withTempDir(async (dir) => {
    const configPath = await writeConfig(dir, {
      maxTorrentBytes: 1024 * 1024,
      maxContentBytes: 100,
      requirePrivate: true,
    });
    const torrentPath = join(dir, 'x.torrent');
    await writeFile(torrentPath, makeTorrent({ totalSize: 2000 }));
    const tools = createTools({ defineTool: (options) => options, pluginConfig: { configPath } });
    const scan = tools.find((tool) => tool.name === 'pt_scan');

    const result = await scan.execute({ torrent: torrentPath }, {});
    assert.equal(result.ok, false);
    assert.equal(result.passkeyPresent, true);
    assert.ok(result.policy.errors.some((item) => item.includes('单种上限')));
    assertNoUndefined(result);
    assert.ok(!JSON.stringify(result).includes('abc1234567890'));
  });
});

test('pt_plan / pt_submit 默认 dry-run，且返回 lossless JSON', async () => {
  await withTempDir(async (dir) => {
    const configPath = await writeConfig(dir, {
      maxTorrentBytes: 1024 * 1024,
      maxContentBytes: 5000,
      requirePrivate: true,
    });
    const torrentPath = join(dir, 'x.torrent');
    await writeFile(torrentPath, makeTorrent({ totalSize: 2000 }));
    const tools = createTools({ defineTool: (options) => options, pluginConfig: { configPath } });
    const plan = tools.find((tool) => tool.name === 'pt_plan');
    const submit = tools.find((tool) => tool.name === 'pt_submit');

    const planResult = await plan.execute({ site: 'my-site', torrent: torrentPath, meta }, {});
    assert.equal(planResult.ok, true);
    assert.equal(planResult.steps.length, 3);
    assert.deepEqual(Object.keys(planResult.steps[0]).sort(), ['method', 'name', 'path']);
    assert.ok(JSON.stringify(planResult).length < 8000);
    assertNoUndefined(planResult);

    const submitResult = await submit.execute({ site: 'my-site', torrent: torrentPath, meta, confirm: false }, {});
    assert.equal(submitResult.ok, true);
    assert.equal(submitResult.dryRun, true);
    assertNoUndefined(submitResult);
  });
});

test('pt_search / pt_grab / pt_organize 默认预览且不泄密', async () => {
  const server = await startMcpServer({ mode: 'sse', token: 'secret-token' });
  const previous = process.env.PT_SECRET_PT_TOOLS_TOKEN;
  process.env.PT_SECRET_PT_TOOLS_TOKEN = 'secret-token';
  try {
    await withTempDir(async (dir) => {
      const configPath = await writeConfig(
        dir,
        { maxTorrentBytes: 1024 * 1024, maxContentBytes: 5000, requirePrivate: true },
        server.url,
      );
      const tools = createTools({ defineTool: (options) => options, pluginConfig: { configPath } });
      const search = tools.find((tool) => tool.name === 'pt_search');
      const grab = tools.find((tool) => tool.name === 'pt_grab');
      const organize = tools.find((tool) => tool.name === 'pt_organize');

      const searchResult = await search.execute({ keyword: 'Test' }, {});
      assert.equal(searchResult.ok, true);
      assert.equal(searchResult.result[0].title, 'Test.Show.2024');
      assertNoUndefined(searchResult);

      const grabResult = await grab.execute({ site: 'mock', torrentId: '1' }, {});
      assert.equal(grabResult.confirm, false);
      assertNoUndefined(grabResult);

      const organizeResult = await organize.execute({ hash: 'abc' }, {});
      assert.equal(organizeResult.mode, 'preview');
      assertNoUndefined(organizeResult);

      const serialized = JSON.stringify([searchResult, grabResult, organizeResult]);
      assert.ok(!serialized.includes('secret-token'));
    });
  } finally {
    if (previous === undefined) delete process.env.PT_SECRET_PT_TOOLS_TOKEN;
    else process.env.PT_SECRET_PT_TOOLS_TOKEN = previous;
    await server.close();
  }
});
