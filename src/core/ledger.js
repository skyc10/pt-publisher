import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { atomicWrite } from './paths.js';

/**
 * 本地提交台账。
 *
 * 站点搜索只索引已过审公开种子，刚提交、还在 pending 的搜不到；
 * 台账记录「已提交、但站内可能还搜不到」的种子，查重前先扫一遍。
 *
 * 可靠性约定：
 * - 写：同目录唯一临时文件 + rename，磁盘上要么旧版本、要么新版本；
 * - 读：损坏/不可读不静默当空，返回 warning；
 * - 提交前可先写 status:"submitting" 意图，成功后改 submitted（flow 层使用）。
 */
export async function loadLedgerWithStatus(file) {
  if (!file) return { entries: [], warning: undefined };
  let raw;
  try {
    raw = await readFile(file, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return { entries: [], warning: undefined };
    return { entries: [], warning: `台账不可读（${file}）：${err?.code ?? err?.message}` };
  }
  try {
    const data = JSON.parse(raw);
    if (!Array.isArray(data)) {
      return { entries: [], warning: `台账格式异常（${file}）：顶层不是数组，已按空台账处理` };
    }
    return { entries: data, warning: undefined };
  } catch (err) {
    return {
      entries: [],
      warning: `台账损坏（${file}）：JSON 解析失败（${err.message}），已按空台账处理；请先备份再修`,
    };
  }
}

export async function loadLedger(file) {
  const { entries } = await loadLedgerWithStatus(file);
  return entries;
}

/** 记一笔提交（同站同 id 覆盖）。 */
export async function recordSubmission(file, entry) {
  if (!file) return;
  const list = await loadLedger(file);
  const next = list.filter(
    (item) => !(item.site === entry.site && String(item.torrentId) === String(entry.torrentId)),
  );
  next.push({ submittedAt: new Date().toISOString(), status: 'submitted', ...entry });
  await atomicWrite(file, `${JSON.stringify(next, null, 2)}\n`);
}

/** 删掉一条台账（重发前手动清），返回删掉的条数。 */
export async function removeLedgerEntry(file, site, torrentId) {
  const list = await loadLedger(file);
  const next = list.filter(
    (item) => !(item.site === site && String(item.torrentId) === String(torrentId)),
  );
  await atomicWrite(file, `${JSON.stringify(next, null, 2)}\n`);
  return list.length - next.length;
}

/** 导出一份带时间戳的备份；文件损坏时按原样复制（.broken.json）。 */
export async function exportLedger(file, dir) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-');
  let raw;
  try {
    raw = await readFile(file, 'utf8');
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
    const target = join(dir, `submitted-${stamp}.json`);
    await atomicWrite(target, '[]\n');
    return { path: target, count: 0, warning: `台账不存在（${file}），已导出空台账` };
  }

  try {
    const data = JSON.parse(raw);
    const target = join(dir, `submitted-${stamp}.json`);
    await atomicWrite(target, `${JSON.stringify(data, null, 2)}\n`);
    return { path: target, count: Array.isArray(data) ? data.length : 0 };
  } catch (err) {
    const target = join(dir, `submitted-${stamp}.broken.json`);
    await atomicWrite(target, raw);
    return { path: target, count: 0, warning: `台账 JSON 损坏，已按原样备份：${err.message}` };
  }
}

/**
 * 在台账里找同款（可能多条）。
 * info_hash 相同最硬；退一步用「总字节数相同 + 片名高度相似」。
 * 可乐等站会重签种子，所以同时比较 infoHash 与 sourceInfoHash。
 */
export function findLedgerHits(list, site, { infoHash, totalSize, name }, similarity) {
  return list.filter(
    (entry) =>
      entry.site === site &&
      ((infoHash && (entry.infoHash === infoHash || entry.sourceInfoHash === infoHash)) ||
        (Number(entry.totalSize) === Number(totalSize) &&
          similarity(entry.torrentName ?? entry.releaseName, name) >= 0.6)),
  );
}
