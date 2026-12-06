import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { main } from '../src/cli/index.js';
import { withTempDir } from '../test-support/tmp.js';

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
