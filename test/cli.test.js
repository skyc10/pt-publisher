import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { main } from '../src/cli/index.js';
import { withTempDir } from '../test-support/tmp.js';
import { makeTorrent } from '../test-support/torrent.js';

const EXAMPLE = fileURLToPath(new URL('../config.example.json', import.meta.url));

function capture() {
  const chunks = [];
  return {
    stream: { write: (value) => chunks.push(String(value)) },
    text: () => chunks.join(''),
  };
}

test('--version 输出版本号', async () => {
  const stdout = capture();
  const stderr = capture();
  const code = await main(['--version'], { stdout: stdout.stream, stderr: stderr.stream });
  assert.equal(code, 0);
  assert.equal(stdout.text().trim(), '0.1.0');
});

test('config check 通过示例配置', async () => {
  const stdout = capture();
  const stderr = capture();
  const code = await main(['config', 'check', '--config', EXAMPLE], {
    stdout: stdout.stream,
    stderr: stderr.stream,
  });
  assert.equal(code, 0);
  assert.ok(stdout.text().includes('✅ 配置校验通过'));
});

test('config check --json 返回可解析 JSON', async () => {
  const stdout = capture();
  const stderr = capture();
  const code = await main(['config', 'check', '--config', EXAMPLE, '--json'], {
    stdout: stdout.stream,
    stderr: stderr.stream,
  });
  assert.equal(code, 0);
  const data = JSON.parse(stdout.text());
  assert.equal(data.ok, true);
  assert.deepEqual(data.sites, ['my-site']);
});

test('sites list 列出站点与 driver', async () => {
  const stdout = capture();
  const stderr = capture();
  const code = await main(['sites', 'list', '--config', EXAMPLE], {
    stdout: stdout.stream,
    stderr: stderr.stream,
  });
  assert.equal(code, 0);
  assert.ok(stdout.text().includes('my-site'));
  assert.ok(stdout.text().includes('nexusphp'));
});

test('找不到配置时退出码为 2', async () => {
  await withTempDir(async (dir) => {
    const stdout = capture();
    const stderr = capture();
    const code = await main(['config', 'check'], {
      stdout: stdout.stream,
      stderr: stderr.stream,
      env: { PT_PUBLISHER_CONFIG: join(dir, 'missing.json') },
    });
    assert.equal(code, 2);
    assert.ok(stderr.text().includes('找不到配置文件'));
  });
});

test('plan 在内容超限时返回退出码 2，且不联网', async () => {
  await withTempDir(async (dir) => {
    const configFile = join(dir, 'config.json');
    const torrentFile = join(dir, 'x.torrent');
    const metaFile = join(dir, 'meta.json');
    await writeFile(
      configFile,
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
        limits: { maxTorrentBytes: 1024 * 1024, maxContentBytes: 100, requirePrivate: true },
      }),
    );
    await writeFile(torrentFile, makeTorrent({ totalSize: 2000 }));
    await writeFile(
      metaFile,
      JSON.stringify({
        mediaId: 'rc1',
        releaseName: 'Test',
        mediaInfo: 'General',
        screenshots: ['1', '2', '3'],
      }),
    );

    const stdout = capture();
    const stderr = capture();
    const code = await main(
      ['plan', '--site', 'my-site', '--torrent', torrentFile, '--meta', metaFile, '--config', configFile],
      { stdout: stdout.stream, stderr: stderr.stream },
    );
    assert.equal(code, 2);
    const data = JSON.parse(stdout.text());
    assert.equal(data.ok, false);
    assert.ok(JSON.stringify(data).includes('单种上限'));
  });
});

test('publish 未加 --yes 时只 dry-run，退出码 3', async () => {
  await withTempDir(async (dir) => {
    const configFile = join(dir, 'config.json');
    const torrentFile = join(dir, 'x.torrent');
    const metaFile = join(dir, 'meta.json');
    await writeFile(
      configFile,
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
        limits: { maxTorrentBytes: 1024 * 1024, maxContentBytes: 5000, requirePrivate: true },
      }),
    );
    await writeFile(torrentFile, makeTorrent({ totalSize: 2000 }));
    await writeFile(
      metaFile,
      JSON.stringify({
        mediaId: 'rc1',
        releaseName: 'Test',
        mediaInfo: 'General',
        screenshots: ['1', '2', '3'],
      }),
    );

    const stdout = capture();
    const stderr = capture();
    const code = await main(
      ['publish', '--site', 'my-site', '--torrent', torrentFile, '--meta', metaFile, '--config', configFile],
      { stdout: stdout.stream, stderr: stderr.stream },
    );
    assert.equal(code, 3);
    const data = JSON.parse(stdout.text());
    assert.equal(data.dryRun, true);
    assert.match(data.note, /未加 --yes/);
  });
});
