/** 测试用 bencode 编码器；只支持 torrent 需要的类型。 */
export function encode(value) {
  if (Buffer.isBuffer(value)) return Buffer.concat([Buffer.from(`${value.length}:`), value]);
  if (typeof value === 'string') {
    const buffer = Buffer.from(value, 'utf8');
    return Buffer.concat([Buffer.from(`${buffer.length}:`), buffer]);
  }
  if (typeof value === 'number') return Buffer.from(`i${value}e`);
  if (Array.isArray(value)) return Buffer.concat([Buffer.from('l'), ...value.map(encode), Buffer.from('e')]);
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    const parts = [Buffer.from('d')];
    for (const key of keys) parts.push(encode(key), encode(value[key]));
    parts.push(Buffer.from('e'));
    return Buffer.concat(parts);
  }
  throw new Error(`bencode encode: 不支持 ${typeof value}`);
}

export function makeTorrent({
  name = 'Test.Release.2024',
  totalSize = 1000,
  fileCount = 1,
  privateFlag = 1,
  announce = 'https://tracker.example.com/announce?passkey=abc1234567890',
} = {}) {
  const info = {
    name,
    'piece length': 262144,
    pieces: Buffer.alloc(20),
    private: privateFlag,
  };

  if (fileCount <= 1) {
    info.length = totalSize;
  } else {
    const base = Math.floor(totalSize / fileCount);
    const files = [];
    for (let index = 0; index < fileCount; index += 1) {
      files.push({
        length: index === fileCount - 1 ? totalSize - base * (fileCount - 1) : base,
        path: [`part${index + 1}.mkv`],
      });
    }
    info.files = files;
  }

  return encode({
    announce,
    'announce-list': [[announce]],
    info,
  });
}
