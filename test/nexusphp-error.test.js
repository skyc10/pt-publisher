import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { silentLogger } from '../src/core/logger.js';
import { createNexusPhp, parseUploadForm } from '../src/drivers/nexusphp.js';
import { makeTorrent } from '../test-support/torrent.js';
import { withTempDir } from '../test-support/tmp.js';

const profile = JSON.parse(
  await readFile(fileURLToPath(new URL('../profiles/nexusphp.example.json', import.meta.url)), 'utf8'),
);
const uploadHtml = await readFile(fileURLToPath(new URL('./fixtures/nexusphp-upload.html', import.meta.url)), 'utf8');
const page = parseUploadForm(uploadHtml, { profile });

const meta = {
  categoryText: '动漫',
  title: 'Test',
  description: 'x',
  mediaInfo: 'General',
  medium: 'Encode',
  videoCodec: 'x265',
  resolution: '2160p',
  audioCodec: 'DDP 5.1',
  team: 'Other',
};

test('NexusPHP 提交失败：错误页写到 workDir/debug 且先脱敏', async () => {
  await withTempDir(async (dir) => {
    const adapter = createNexusPhp(profile, { id: 'my-site', baseUrl: 'https://pt.example.com' });
    const ctx = {
      siteId: 'my-site',
      profile,
      baseUrl: 'https://pt.example.com',
      cookie: 'SID=secret',
      page,
      workDir: dir,
      logger: silentLogger(),
      request: async (url) => ({
        status: 500,
        text: '<html><body>Cookie: SID=secretvalue passkey=abcdef123456</body></html>',
        bytes: Buffer.alloc(0),
        url,
        finalUrl: url,
      }),
    };

    await assert.rejects(
      () => adapter.submit({ torrentBuffer: makeTorrent(), meta }, ctx),
      /NexusPHP 发布失败/,
    );

    const files = await readdir(join(dir, 'debug'));
    assert.equal(files.length, 1);
    const content = await readFile(join(dir, 'debug', files[0]), 'utf8');
    assert.ok(!content.includes('secretvalue'));
    assert.ok(!content.includes('abcdef123456'));
    assert.ok(content.includes('Cookie: ***'));

    assert.equal(existsSync(join(process.cwd(), 'last-error-my-site.html')), false);
  });
});
