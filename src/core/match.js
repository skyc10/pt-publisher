import { parseSizeText } from './torrent.js';

/** 归一化：小写、去扩展名、去所有分隔符与括号。 */
export function normTitle(input) {
  return String(input ?? '')
    .toLowerCase()
    .replace(/\.(mkv|mp4|torrent)$/i, '')
    .replace(/[\s._\-[\]()（）【】]+/g, '');
}

/** 双字母组 Dice 相似度，0–1；对中英文标题都成立。 */
export function similarity(a, b) {
  const x = normTitle(a);
  const y = normTitle(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.includes(y) || y.includes(x)) return 0.9;

  const grams = (value) => {
    const map = new Map();
    for (let i = 0; i < value.length - 1; i += 1) {
      const gram = value.slice(i, i + 2);
      map.set(gram, (map.get(gram) ?? 0) + 1);
    }
    return map;
  };
  const ga = grams(x);
  const gb = grams(y);
  let intersection = 0;
  for (const [gram, count] of ga) intersection += Math.min(count, gb.get(gram) ?? 0);
  const total = Math.max(0, x.length - 1) + Math.max(0, y.length - 1);
  return total ? (2 * intersection) / total : 0;
}

function sizeEvidence(result, sizeBytes) {
  if (!sizeBytes) return { kind: 'none' };
  if (result.size != null && Number(result.size) === Number(sizeBytes)) return { kind: 'exact' };
  if (result.sizeText) {
    const window = parseSizeText(result.sizeText);
    if (window && sizeBytes >= window.lo && sizeBytes <= window.hi) return { kind: 'window', text: result.sizeText };
  }
  return { kind: 'none' };
}

/** 按片名相似度排序的候选（核验顺序用）。 */
export function rankCandidates(results, expected, sizeBytes) {
  return results
    .map((hit) => ({ hit, score: similarity(hit.title, expected), size: sizeEvidence(hit, sizeBytes) }))
    .sort((a, b) => b.score - a.score);
}

/**
 * 在搜索结果里挑最像同款的一条。
 * 注意：片名相似度只用来排候选，不能单独判定同款。
 */
export function pickMatch(results, expected, sizeBytes) {
  const rank = { exact: 3, strong: 2, probable: 1 };
  const judged = [];
  for (const candidate of rankCandidates(results, expected, sizeBytes)) {
    let confidence;
    let reason;
    if (candidate.size.kind === 'exact' && candidate.score >= 0.2) {
      confidence = 'exact';
      reason = '字节数完全相等';
    } else if (candidate.size.kind === 'window' && candidate.score >= 0.3) {
      confidence = 'strong';
      reason = `大小 ${candidate.size.text} 与本地一致（四舍五入窗口内），片名相似度 ${candidate.score.toFixed(2)}`;
    } else if (candidate.score >= 0.55) {
      confidence = 'probable';
      reason = `片名相似度 ${candidate.score.toFixed(2)}，大小无法核对`;
    }
    if (confidence) judged.push({ ...candidate, confidence, reason });
  }
  judged.sort((a, b) => rank[b.confidence] - rank[a.confidence] || b.score - a.score);
  return judged[0];
}
