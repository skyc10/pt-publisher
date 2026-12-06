import test from 'node:test';
import assert from 'node:assert/strict';
import { redact } from '../src/core/redact.js';

test('JSON 序列化的 Cookie 会被脱敏', () => {
  const out = redact(JSON.stringify({ Cookie: 'SID=secretvalue' }));
  assert.equal(out, '{"Cookie":"***"}');
  assert.ok(!out.includes('secretvalue'));
});

test('嵌套 headers 对象按键名脱敏', () => {
  const out = redact({ headers: { Cookie: 'SID=secretvalue', 'X-API-Key': 'rcapi_1234567890' } });
  assert.deepEqual(out, { headers: { Cookie: '***', 'X-API-Key': '***' } });
});

test('path 型 passkey 脱敏', () => {
  const out = redact('https://tracker.example.com/announce/abcdef1234567890');
  assert.equal(out, 'https://tracker.example.com/announce/***');
});

test('普通 announce 路径不误伤', () => {
  assert.equal(redact('https://example.com/announce'), 'https://example.com/announce');
});

test('header 文本脱敏', () => {
  const out = redact('Cookie: SID=secretvalue\nAuthorization: Bearer abcdefghijklmnop');
  assert.ok(!out.includes('secretvalue'));
  assert.ok(!out.includes('abcdefghijklmnop'));
});

test('query passkey 脱敏', () => {
  const out = redact('https://tracker.example.com/announce?passkey=abcdef123456');
  assert.ok(!out.includes('abcdef123456'));
});

test('普通文本保持不变', () => {
  assert.equal(redact('hello world'), 'hello world');
});
