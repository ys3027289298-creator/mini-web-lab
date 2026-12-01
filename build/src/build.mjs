
// 打包：依赖拓扑排序、循环检测、代码分割、体积统计
export function topoSort(graph) {
  const indeg = new Map();
  const nodes = new Set(Object.keys(graph));
  for (const deps of Object.values(graph)) for (const d of deps) nodes.add(d);
  for (const n of nodes) indeg.set(n, 0);
  for (const [, deps] of Object.entries(graph)) for (const d of deps) indeg.set(d, (indeg.get(d) ?? 0) + 1);
  const q = [...nodes].filter((n) => indeg.get(n) === 0).sort();
  const out = [];
  while (q.length) {
    const n = q.shift();
    out.push(n);
    for (const d of graph[n] ?? []) {
      indeg.set(d, indeg.get(d) - 1);
      if (indeg.get(d) === 0) { q.push(d); q.sort(); }
    }
  }
  return out.length === nodes.size ? { ok: true, order: out } : { ok: false, cyclic: [...nodes].filter((n) => !out.includes(n)) };
}

// 找出环：从某点出发能回到自己
export function findCycle(graph) {
  const color = new Map();
  const path = [];
  const dfs = (n) => {
    color.set(n, 1); path.push(n);
    for (const d of graph[n] ?? []) {
      if (color.get(d) === 1) return path.slice(path.indexOf(d)).concat(d);
      if (!color.get(d)) { const r = dfs(d); if (r) return r; }
    }
    color.set(n, 2); path.pop();
    return null;
  };
  for (const n of Object.keys(graph)) {
    if (!color.get(n)) { const r = dfs(n); if (r) return r; }
  }
  return null;
}

// 代码分割：常一起出现的依赖归到同一 chunk
export function splitChunks(entries, { maxChunk = 3 } = {}) {
  const chunks = [];
  const seen = new Map();
  for (const e of entries) {
    let placed = false;
    for (const c of chunks) {
      if (c.size >= maxChunk) continue;
      if (c.some((x) => e.deps.includes(x) || x.deps.includes(e.name))) {
        c.push(e); e.deps.forEach((d) => seen.set(d, c)); placed = true; break;
      }
    }
    if (!placed) chunks.push([e]);
  }
  return chunks.map((c) => ({ names: c.map((x) => x.name), size: c.reduce((a, x) => a + (x.size ?? 0), 0) }));
}

// 体积：原始、gzip 估算（按重复度）
export function estimateGzip(size, entropy = 0.5) {
  if (size < 0 || entropy < 0 || entropy > 1) return -1;
  return Math.round(size * entropy);
}
