import { readFile } from 'node:fs/promises';
import { parseTorrentBuffer, publicTorrent } from '../core/torrent.js';
import { TorrentError } from '../core/errors.js';

export { publicTorrent };

export function stripTrailingSlash(value) {
  return String(value ?? '').replace(/\/+$/, '');
}

export function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function unescapeHtml(value) {
  return String(value ?? '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

export function stripTags(value) {
  return unescapeHtml(String(value ?? '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

/** 读取 plan/submit 的种子输入：torrentBuffer 优先，其次 torrentPath。 */
export async function readTorrentInput(input = {}) {
  if (input.torrentBuffer) {
    const buffer = Buffer.from(input.torrentBuffer);
    return { buffer, torrent: parseTorrentBuffer(buffer) };
  }
  if (input.torrentPath) {
    const buffer = await readFile(input.torrentPath);
    return { buffer, torrent: parseTorrentBuffer(buffer) };
  }
  return undefined;
}

/** 把字段数组转成 FormData；file 字段用 Blob。 */
export function fieldsToFormData(fields) {
  const form = new FormData();
  for (const field of fields) {
    if (field.filename) {
      form.append(field.name, new Blob([field.value], { type: field.type ?? 'application/octet-stream' }), field.filename);
    } else if (Array.isArray(field.value)) {
      for (const item of field.value) form.append(field.name, String(item));
    } else if (field.value !== undefined && field.value !== null) {
      form.append(field.name, String(field.value));
    }
  }
  return form;
}

/** 测试/预览用：字段数组转普通对象（同名多值保留数组）。 */
export function fieldsToObject(fields) {
  const out = {};
  for (const field of fields) {
    if (field.filename) {
      out[field.name] = `<file:${field.filename}>`;
      continue;
    }
    if (out[field.name] === undefined) out[field.name] = field.value;
    else if (Array.isArray(out[field.name])) out[field.name].push(field.value);
    else out[field.name] = [out[field.name], field.value];
  }
  return out;
}

/** 解析表单里的 input 标签（name/value/type/id），顺序保留。 */
export function parseInputs(html) {
  const inputs = [];
  const re = /<input\b[^>]*>/gi;
  let match;
  while ((match = re.exec(html))) {
    const tag = match[0];
    const attrs = {};
    for (const attr of tag.matchAll(/([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
      attrs[attr[1].toLowerCase()] = attr[3] ?? attr[4] ?? attr[5] ?? '';
    }
    inputs.push({
      tag,
      name: attrs.name,
      value: attrs.value ?? '',
      type: (attrs.type ?? 'text').toLowerCase(),
      id: attrs.id,
    });
  }
  return inputs;
}

export function assertTorrentBuffer(buffer, label = 'torrent') {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new TorrentError(`${label}: 缺少 .torrent 内容`);
  }
}
