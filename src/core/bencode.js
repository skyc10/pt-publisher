import { TorrentError } from './errors.js';

/**
 * Bencode 解码（只读）。
 * 增加 maxDepth / maxBytes：公开工具会解析用户给的 .torrent，
 * 不能让恶意嵌套把调用栈打爆。
 */
export function decode(buf, { maxDepth = 64, maxBytes = 64 * 1024 * 1024 } = {}) {
  if (!Buffer.isBuffer(buf)) throw new TorrentError('bencode: 需要 Buffer');
  if (buf.length > maxBytes) throw new TorrentError(`bencode: 文件超过 ${maxBytes} 字节上限`);

  let offset = 0;
  const need = (count) => {
    if (offset + count > buf.length) throw new TorrentError(`bencode: 数据在 ${offset} 处截断`);
  };

  function parse(depth) {
    if (depth > maxDepth) throw new TorrentError(`bencode: 嵌套超过 ${maxDepth} 层`);
    need(1);
    const marker = buf[offset];

    if (marker === 0x69) {
      const end = buf.indexOf(0x65, offset + 1);
      if (end < 0) throw new TorrentError(`bencode: 整数缺少结尾 e（${offset}）`);
      const text = buf.toString('ascii', offset + 1, end);
      if (!/^-?\d+$/.test(text)) throw new TorrentError(`bencode: 非法整数 "${text}"`);
      offset = end + 1;
      return Number(text);
    }

    if (marker === 0x6c) {
      offset += 1;
      const list = [];
      for (;;) {
        need(1);
        if (buf[offset] === 0x65) {
          offset += 1;
          return list;
        }
        list.push(parse(depth + 1));
      }
    }

    if (marker === 0x64) {
      offset += 1;
      const dict = {};
      for (;;) {
        need(1);
        if (buf[offset] === 0x65) {
          offset += 1;
          return dict;
        }
        const key = parse(depth + 1);
        if (!Buffer.isBuffer(key)) throw new TorrentError('bencode: 字典键必须是字符串');
        dict[key.toString('utf8')] = parse(depth + 1);
      }
    }

    if (marker >= 0x30 && marker <= 0x39) {
      const colon = buf.indexOf(0x3a, offset);
      if (colon < 0) throw new TorrentError(`bencode: 字符串缺少冒号（${offset}）`);
      const length = Number(buf.toString('ascii', offset, colon));
      if (!Number.isInteger(length) || length < 0) throw new TorrentError('bencode: 非法字符串长度');
      offset = colon + 1;
      need(length);
      const value = buf.subarray(offset, offset + length);
      offset += length;
      return value;
    }

    throw new TorrentError(`bencode: 非法字节 0x${marker.toString(16)} @ ${offset}`);
  }

  return parse(0);
}

/** 找到顶层字典里 info 值的原始字节区间 [start, end)。 */
export function findInfoRange(buf, { maxDepth = 64 } = {}) {
  if (!Buffer.isBuffer(buf) || buf[0] !== 0x64) throw new TorrentError('bencode: 顶层不是字典');
  let offset = 1;
  while (offset < buf.length && buf[offset] !== 0x65) {
    const colon = buf.indexOf(0x3a, offset);
    if (colon < 0) throw new TorrentError('bencode: 键缺少冒号');
    const length = Number(buf.toString('ascii', offset, colon));
    if (!Number.isInteger(length) || length < 0) throw new TorrentError('bencode: 非法键长度');
    const keyStart = colon + 1;
    const key = buf.toString('utf8', keyStart, keyStart + length);
    offset = keyStart + length;
    const start = offset;
    offset = skipValue(buf, offset, 0, maxDepth);
    if (key === 'info') return [start, offset];
  }
  throw new TorrentError('bencode: 找不到 info 字典');
}

function skipValue(buf, start, depth, maxDepth) {
  if (depth > maxDepth) throw new TorrentError(`bencode: 嵌套超过 ${maxDepth} 层`);
  if (start >= buf.length) throw new TorrentError('bencode: 数据截断');
  const marker = buf[start];

  if (marker === 0x69) {
    const end = buf.indexOf(0x65, start + 1);
    if (end < 0) throw new TorrentError('bencode: 整数缺少结尾 e');
    return end + 1;
  }

  if (marker === 0x6c || marker === 0x64) {
    let offset = start + 1;
    while (offset < buf.length && buf[offset] !== 0x65) {
      offset = skipValue(buf, offset, depth + 1, maxDepth);
    }
    if (offset >= buf.length) throw new TorrentError('bencode: 容器缺少结尾 e');
    return offset + 1;
  }

  if (marker >= 0x30 && marker <= 0x39) {
    const colon = buf.indexOf(0x3a, start);
    if (colon < 0) throw new TorrentError('bencode: 字符串缺少冒号');
    const length = Number(buf.toString('ascii', start, colon));
    if (!Number.isInteger(length) || length < 0) throw new TorrentError('bencode: 非法字符串长度');
    const end = colon + 1 + length;
    if (end > buf.length) throw new TorrentError('bencode: 字符串越界');
    return end;
  }

  throw new TorrentError(`bencode: 非法字节 0x${marker.toString(16)}`);
}
