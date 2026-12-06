import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { silentLogger } from '../src/core/logger.js';
import {
  buildUploadFields,
  createNexusPhp,
  extractError,
  parseSearchResults,
  parseUploadForm,
  resolveOption,
} from '../src/drivers/nexusphp.js';
import { fieldsToObject } from '../src/drivers/util.js';
import { makeTorrent } from '../test-support/torrent.js';

const profile = JSON.parse(
  await readFile(fileURLToPath(new URL('../profiles/nexusphp.example.json', import.meta.url)), 'utf8'),
);
const uploadHtml = await readFile(fileURLToPath(new URL('./fixtures/nexusphp-upload.html', import.meta.url)), 'utf8');
const searchHtml = await readFile(fileURLToPath(new URL('./fixtures/nexusphp-search.html', import.meta.url)), 'utf8');

const page = parseUploadForm(uploadHtml, { profile });

const meta = {
  categoryText: '动漫',
  title: 'Test.Show.2024.1080p.BluRay.x265-TEST',
  subtitle: '测试副标题',
  description: '[b]测试简介[/b]',
  mediaInfo: 'General\nComplete name: test.mkv\nVideo\nCodec: HEVC\nAudio\nFLAC',
  medium: 'Encode',
  videoCodec: 'x265',
  resolution: '2160p',
  audioCodec: 'DDP 5.1',
  team: 'Other',
  tags: ['中字', '完结'],
};

test('解析 upload.php：分类、mode、下拉、标签、隐藏字段', () => {
  assert.deepEqual(page.categories.map((item) => item.text), ['电影', '动漫']);
  assert.equal(page.mode, '4');
  assert.equal(page.qrValue, '发布');
  assert.ok(page.selects['medium_sel[4]'].length >= 3);
  assert.deepEqual(page.tagOptions.map((item) => item.value), ['1', '2']);
  assert.deepEqual(page.hiddenInputs, [{ name: 'form_token', value: 'tok123' }]);
  assert.equal(resolveOption(page.selects['standard_sel[4]'], '4K'), '5');
});

test('构造 takeupload 字段：别名归一化、mode、标签、隐藏字段', () => {
  const built = buildUploadFields({
    profile,
    meta,
    page,
    torrentBuffer: makeTorrent(),
    torrentFilename: 'x.torrent',
  });
  const fields = fieldsToObject(built.fields);
  assert.equal(fields.type, '405');
  assert.equal(fields.name, meta.title);
  assert.equal(fields['medium_sel[4]'], '7');
  assert.equal(fields['codec_sel[4]'], '6');
  assert.equal(fields['standard_sel[4]'], '5');
  assert.equal(fields['audiocodec_sel[4]'], '1');
  assert.equal(fields['team_sel[4]'], '1');
  assert.deepEqual(fields['tags[4][]'], ['1', '2']);
  assert.equal(fields.form_token, 'tok123');
  assert.equal(fields.qr, '发布');
  assert.equal(fields.file, '<file:x.torrent>');
});

test('解析搜索结果与错误页', () => {
  const hits = parseSearchResults(searchHtml);
  assert.equal(hits.length, 2);
  assert.equal(hits[0].id, '123');
  assert.equal(hits[0].title, 'Test.Show.2024.1080p.BluRay.x265-TEST');
  assert.equal(hits[0].sizeText, '2.93 GB');
  assert.equal(hits[1].sizeText, '1,024.00 MB');

  const error = extractError('<td class="text">出错了 passkey=abcdef123456</td>');
  assert.ok(error.includes('出错了'));
  assert.ok(!error.includes('abcdef123456'));
});

test('plan 使用注入的 page，不联网', async () => {
  const adapter = createNexusPhp(profile, { id: 'my-site', baseUrl: 'https://pt.example.com' });
  const ctx = {
    siteId: 'my-site',
    profile,
    baseUrl: 'https://pt.example.com',
    page,
    logger: silentLogger(),
  };
  const out = await adapter.plan({ torrentBuffer: makeTorrent(), meta }, ctx);
  assert.deepEqual(out.missing, []);
  assert.equal(out.category.text, '动漫');
  assert.equal(out.steps.length, 2);
});

test('submit 发送 multipart，并解析 details.php?id', async () => {
  const adapter = createNexusPhp(profile, { id: 'my-site', baseUrl: 'https://pt.example.com' });
  const calls = [];
  const ctx = {
    siteId: 'my-site',
    profile,
    baseUrl: 'https://pt.example.com',
    cookie: 'SID=test',
    page,
    logger: silentLogger(),
    request: async (url, options) => {
      calls.push({ url, ...options });
      return {
        status: 200,
        text: '',
        bytes: Buffer.alloc(0),
        url,
        finalUrl: 'https://pt.example.com/details.php?id=123',
      };
    },
  };
  const out = await adapter.submit({ torrentBuffer: makeTorrent(), meta }, ctx);
  assert.equal(out.ok, true);
  assert.equal(out.torrentId, '123');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].headers.Cookie, 'SID=test');
  assert.equal(calls[0].body.get('type'), '405');
  assert.ok(calls[0].body.get('file'));
});
