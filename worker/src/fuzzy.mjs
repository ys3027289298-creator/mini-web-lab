// 确定性模糊匹配内核：子序列对齐 + 词首/连续奖励的 DP 评分。
// 纯函数、无 DOM、无随机、无定时器：主线程与 Worker（Node worker_threads / 浏览器 Worker）
// 跑的是同一份代码，因此两边结果严格一致，重放必然得到同一最终结果。

// 词分隔符：空白与常见标点（含中文标点）。命中分隔符之后的字符算词首。
const SEPARATOR = /[\s\-_/,.:;!?（）()\[\]【】、，。；：'"·|#@&*+=<>~`]/;

export function isWordBoundary(text, i) {
  return i === 0 || SEPARATOR.test(text[i - 1] ?? ' ');
}

export function normalizeQuery(q) {
  return String(q ?? '').toLowerCase().trim();
}

// fnv1a 32 位签名：给结果列表一个稳定指纹，用于双跑一致性校验。
export function fnv1aHex(input) {
  let h = 0x811c9dc5;
  const s = String(input);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function resultSignature(results) {
  const canonical = results
    .map((r) => `${r.id}:${Number(r.score).toFixed(3)}:${r.title ?? ''}`)
    .join('|');
  return `fnv1a-${fnv1aHex(canonical)}`;
}

/**
 * 单个文本字段上的最佳子序列匹配评分（O(q·t) DP）。
 *
 * 状态：dp[i] = 已经匹配完 q 的前 k 个字符、且第 k 个字符落在 text 位置 i 时的最高分。
 * 转移奖励是马尔可夫的：
 *   基础命中        +2
 *   词首/分隔后命中 +14
 *   与上一匹配位相邻 +8（连续串每多连一个字就再拿一次，链式累加）
 * 不可达返回 { ok:false, score:-Infinity }。
 */
export function fuzzyMatchDP(query, text) {
  const q = normalizeQuery(query);
  const t = String(text ?? '').toLowerCase();
  if (q.length === 0) return { ok: true, score: 0, positions: [] };
  const m = q.length;
  const n = t.length;
  if (m > n) return { ok: false, score: -Infinity, positions: [] };

  let prev = new Float64Array(n).fill(-Infinity);
  let layerReached = false;
  for (let k = 0; k < m; k++) {
    const cur = new Float64Array(n).fill(-Infinity);
    const qc = q[k];
    let bestPrev = -Infinity; // max(prev[0..i-1])，随 i 滚动
    layerReached = false;
    for (let i = 0; i < n; i++) {
      const prevAtI = prev[i];
      if (t[i] === qc) {
        const base = 2 + (isWordBoundary(t, i) ? 14 : 0);
        let from;
        if (k === 0) {
          // 第一个 query 字符没有前驱层，直接从 0 起评。
          from = 0;
        } else {
          from = bestPrev;
          // 与上一个匹配位置相邻：额外连续奖励（bestPrev 里的 prev[i-1] 不含此奖励）
          if (i > 0 && Number.isFinite(prev[i - 1])) {
            from = Math.max(from, prev[i - 1] + 8);
          }
        }
        if (Number.isFinite(from)) {
          cur[i] = base + from;
          layerReached = true;
        }
      }
      if (Number.isFinite(prevAtI) && prevAtI > bestPrev) bestPrev = prevAtI;
    }
    if (!layerReached) return { ok: false, score: -Infinity, positions: [] };
    prev = cur;
  }

  let best = -Infinity;
  let endPos = -1;
  for (let i = 0; i < n; i++) {
    if (prev[i] > best) {
      best = prev[i];
      endPos = i;
    }
  }
  // 长度微调：同等匹配质量下，更短的文本（更紧凑的标题）略微靠前；
  // 系数很小，只作同分附近的 tiebreaker，不能压过词首/连续奖励。
  const score = best + Math.max(0, 32 - n) * 0.1;
  return { ok: true, score, endPos };
}

// 字段权重：标题是主检索面，英文名/别名次之，标签与分类再次。
export const FIELD_WEIGHTS = { title: 1.0, alias: 0.95, tags: 0.7, category: 0.5 };

/**
 * 对一条候选的各字段打分，取加权后的最高分字段作为记录分。
 * query 支持空白分词：每个 token 都必须在至少一个字段命中（AND），
 * 记录分取所有 token 在「最佳字段组合」上的和——这里用逐 token 取各字段
 * 加权最高分再求和，保证多 token 查询不会因为字段分散而漏判。
 */
export function scoreCandidate(candidate, query) {
  const tokens = normalizeQuery(query).split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return { ok: true, score: 0 };
  const fields = {
    title: candidate.title ?? '',
    alias: candidate.alias ?? '',
    tags: Array.isArray(candidate.tags) ? candidate.tags.join(' ') : String(candidate.tags ?? ''),
    category: candidate.category ?? '',
  };
  let total = 0;
  const matchedFields = new Set();
  for (const token of tokens) {
    let bestToken = -Infinity;
    for (const [name, text] of Object.entries(fields)) {
      const r = fuzzyMatchDP(token, text);
      if (r.ok) {
        const weighted = r.score * FIELD_WEIGHTS[name];
        if (weighted > bestToken) {
          bestToken = weighted;
          matchedFields.add(name);
        }
      }
    }
    if (!Number.isFinite(bestToken)) return { ok: false, score: -Infinity, matchedFields: [] };
    total += bestToken;
  }
  return { ok: true, score: total, matchedFields: [...matchedFields] };
}

/**
 * 确定性排序：分数降序，分数相同按原始下标/ id 升序。
 * 全序裁决不依赖对象遍历顺序，保证同一数据集 + 同一查询任意次/任意线程结果一致。
 */
export function rankHits(hits, limit) {
  const sorted = hits.slice().sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.id !== b.id) return a.id - b.id;
    return (a.index ?? 0) - (b.index ?? 0);
  });
  return Number.isFinite(limit) ? sorted.slice(0, limit) : sorted;
}

/**
 * 同步全量扫描（主线程旧路径 / 测试 oracle 用）：在候选对象数组上做模糊匹配。
 * 这就是题面里「每敲一个键在主线程把五万条跑一遍」的等价实现。
 */
export function searchCandidatesSync(records, query, { limit = 20 } = {}) {
  const hits = [];
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const s = scoreCandidate(r, query);
    if (s.ok) hits.push({ id: r.id, index: i, score: s.score, title: r.title, category: r.category, tags: r.tags });
  }
  return rankHits(hits, limit);
}

/**
 * 合并多个分片 Worker 的本地 top-K：直接拼接后全局重排。
 * 分片按记录下标切分、互不重叠；每个分片返回各自 top limit，
 * 全局 top limit 一定在各分片 top limit 的并集中。
 */
export function mergeShardResults(shardResults, limit = 20) {
  const all = [];
  for (const part of shardResults) {
    if (!part) continue;
    for (const h of part) all.push(h);
  }
  return rankHits(all, limit);
}
