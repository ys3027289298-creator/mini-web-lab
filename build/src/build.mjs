
// 打包：依赖拓扑排序、循环检测、代码分割、体积统计
//
// 代码分割的粒度由网络条件定出（见 optimalChunkBytes / granularityCost）：
//   请求总开销 = 请求数 N × 单次握手耗时 t
//   传输总耗时 = 体积 M / 带宽 B
// 令两者相等，并代入 N = M / g（g 为单块粒度），得最优粒度 g* = B · t。
// 公共依赖采用 runtime-shared-on-demand 策略（见 SHARED_POLICY / planChunks）：
// 跨路由共享模块抽成运行时单例共享块、按需加载；首屏闭包内的基础库进 main 初始块；
// 共享块按路由亲和簇分组且受 maxBytes 硬上限约束，避免多处引用的动态模块退化成一个大 chunk。

// 拓扑排序：graph[node] = 它依赖的节点列表（依赖方向的反图口径，输出为入口在前）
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

// 体积：原始、gzip 估算（按压缩率 entropy，0~1；JS minified 典型 0.32 左右）
export function estimateGzip(size, entropy = 0.5) {
  if (size < 0 || entropy < 0 || entropy > 1) return -1;
  return Math.round(size * entropy);
}

// 字节数格式化为十进制 KB/MB（与带宽 bps、题目“三兆”口径一致）
export function formatBytes(n) {
  if (!Number.isFinite(n)) return String(n);
  if (n < 1000) return `${n} B`;
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)} KB`;
  return `${(n / 1_000_000).toFixed(2)} MB`;
}

// ---------------------------------------------------------------------------
// 网络模型与最优分割粒度
// ---------------------------------------------------------------------------

// 网络剖面：bandwidthBps 为比特/秒，handshakeMs 为单个请求的固定开销
// （TCP/TLS 握手 + HTTP/2 流建立/调度 + 往返中不随字节数变化的部分）
export const NETWORK_PROFILES = Object.freeze({
  // Lighthouse “Slow 4G” 口径：1.6 Mbps、RTT 150ms
  'slow-4g': { label: 'Slow 4G（1.6 Mbps / 150ms）', bandwidthBps: 1_600_000, handshakeMs: 150, protocol: 'h2' },
  // 参考基线：典型家庭宽带/4G 10 Mbps，HTTP/2 复用后单请求固定开销按 100ms 计
  'typical-h2': { label: '典型宽带/4G + HTTP/2（10 Mbps / 100ms）', bandwidthBps: 10_000_000, handshakeMs: 100, protocol: 'h2' },
  // 良好网络：50 Mbps、20ms RTT
  'fast-h2': { label: '5G/千兆宽带 + HTTP/2（50 Mbps / 20ms）', bandwidthBps: 50_000_000, handshakeMs: 20, protocol: 'h2' },
  // HTTP/1.1 冷连接：TCP+TLS 约 3 个 RTT，按 300ms 计
  'h1-cold': { label: 'HTTP/1.1 冷连接（10 Mbps / 300ms）', bandwidthBps: 10_000_000, handshakeMs: 300, protocol: 'h1' },
});

export const DEFAULT_NETWORK = 'typical-h2';
export const DEFAULT_GZIP_RATIO = 0.32;

export function resolveNetwork(network = DEFAULT_NETWORK) {
  if (typeof network === 'string') {
    const p = NETWORK_PROFILES[network];
    if (!p) throw new RangeError(`未知网络剖面: ${network}`);
    return { key: network, ...p };
  }
  if (!network || typeof network !== 'object') throw new RangeError('network 必须是剖面名或 { bandwidthBps, handshakeMs }');
  const n = { key: network.key ?? 'custom', label: network.label ?? '自定义网络', protocol: network.protocol ?? 'h2', ...network };
  if (!(n.bandwidthBps > 0) || !(n.handshakeMs > 0)) throw new RangeError('bandwidthBps 与 handshakeMs 必须为正数');
  return n;
}

// 最优单块粒度 g* = B · t（字节）。B 为字节/秒，t 为秒。
// 这正是题目“N×握手耗时 = 体积/带宽”在 N=M/g 下的相等点。
export function optimalChunkBytes(network = DEFAULT_NETWORK) {
  const n = resolveNetwork(network);
  return (n.bandwidthBps / 8) * (n.handshakeMs / 1000);
}

// 由网络条件推出粒度配置：target 为相等点，max 为硬上限（默认 2 倍，防大 chunk），
// min 为建议合并下限（默认 1/4，过小的块合并以压请求数）。
export function deriveGranularity(network = DEFAULT_NETWORK, { maxFactor = 2, minFactor = 0.25 } = {}) {
  const n = resolveNetwork(network);
  const targetBytes = Math.round(optimalChunkBytes(n));
  return {
    network: n,
    targetBytes,
    maxBytes: Math.round(targetBytes * maxFactor),
    minBytes: Math.round(targetBytes * minFactor),
  };
}

const roundMs = (x) => Math.round(x * 1000) / 1000;

// 题目式子的直接核算：给定总字节 M 与候选粒度 g，比较 N·t 与 M/B。
// balanceRatio = 单块传输时间 / 单请求握手耗时，等于 1 即落在最优粒度。
export function granularityCost({ totalBytes, chunkBytes, network = DEFAULT_NETWORK }) {
  const n = resolveNetwork(network);
  const bytesPerSec = n.bandwidthBps / 8;
  const requests = Math.max(1, Math.ceil(totalBytes / chunkBytes));
  const handshakeTotalMs = requests * n.handshakeMs;
  const transferTotalMs = (totalBytes / bytesPerSec) * 1000;
  const chunkTransferMs = (chunkBytes / bytesPerSec) * 1000;
  const balancedChunkBytes = bytesPerSec * (n.handshakeMs / 1000);
  return {
    requests,
    handshakeMsPerRequest: n.handshakeMs,
    handshakeTotalMs: roundMs(handshakeTotalMs), // N × t
    transferTotalMs: roundMs(transferTotalMs),  // M / B
    totalMs: roundMs(handshakeTotalMs + transferTotalMs),
    chunkTransferMs: roundMs(chunkTransferMs),   // g / B
    balancedChunkBytes: Math.round(balancedChunkBytes),
    balanceRatio: Math.round((chunkTransferMs / n.handshakeMs) * 1000) / 1000,
  };
}

// ---------------------------------------------------------------------------
// 公共依赖策略
// ---------------------------------------------------------------------------

// runtime-shared-on-demand：
//  - 被 >= minRoutes 条路由闭包引用、且体积 >= minBytes 的模块抽为 shared 块；
//  - shared 块由运行时模块注册表单例共享（同一 URL 只下载/求值一次，跨路由缓存复用），
//    不挂在首屏静态 vendor 上：当前路由不用就不加载（首屏轻），用了也不重复下载；
//  - 首屏入口闭包内的基础库进 main 初始块（它们首屏本来就要用，vendor 化不浪费）；
//  - 小体积共享模块（< minBytes）不抽块，按路由内联复制——复制代价低于一次请求的固定开销；
//  - 所有块受 maxBytes（= capFactor × g*）约束；共享模块先按路由引用亲和簇分组再装箱，
//    杜绝“多处引用的动态模块被打包器归并进一个巨型公共块”的退化。
export const SHARED_POLICY = Object.freeze({
  id: 'runtime-shared-on-demand',
  minRoutes: 2,
  minBytes: 20_000,
  capFactor: 2,
  eagerVendor: false,
  note: '跨路由公共库抽运行时单例 shared 块、按需加载；首屏闭包基础库进 main；小共享允许复制；块大小受 2g* 上限约束',
});

// 参考应用的首屏体积上界（原始 minified 字节预算）。参考图规划实测 654 KB，留约 7% 余量。
export const FIRST_SCREEN_BUDGET_BYTES = 700_000;

// ---------------------------------------------------------------------------
// 底层 splitChunks：保持旧签名与返回形状 { names, size }
// 修复点：旧实现用数组的 .size 判上限（恒为 undefined），maxChunk 实际不生效；
// 这里按累计字节正确执行上限，并保持“依赖邻接才归组”的原启发式与确定性。
// maxChunk 单位为字节；不传则不设上限（与旧实现实际行为一致）。
// ---------------------------------------------------------------------------
export function splitChunks(entries, { maxChunk = Number.POSITIVE_INFINITY } = {}) {
  const chunks = []; // { items: Entry[], size: number }
  for (const e of entries) {
    const s = Number(e.size) || 0;
    let hit = null;
    for (const c of chunks) {
      if (c.size + s > maxChunk) continue;
      const affined = c.items.some(
        (x) => (e.deps ?? []).includes(x.name) || (x.deps ?? []).includes(e.name),
      );
      if (affined) { hit = c; break; }
    }
    if (!hit) { hit = { items: [], size: 0 }; chunks.push(hit); }
    hit.items.push(e);
    hit.size += s;
  }
  return chunks.map((c) => ({ names: c.items.map((x) => x.name), size: c.size }));
}

// ---------------------------------------------------------------------------
// 路由感知的确定性分块规划
// ---------------------------------------------------------------------------

const compareNames = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const slug = (s) => String(s).replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'route';

// 沿 deps / dynamicDeps 求传递闭包（依赖方向：模块 -> 它依赖的模块）
function closureFrom(seeds, byName) {
  const seen = new Set();
  const stack = [...seeds];
  while (stack.length) {
    const name = stack.pop();
    if (seen.has(name)) continue;
    seen.add(name);
    const m = byName.get(name);
    for (const d of m?.deps ?? []) if (!seen.has(d)) stack.push(d);
    for (const d of m?.dynamicDeps ?? []) if (!seen.has(d)) stack.push(d);
  }
  return seen;
}

// 确定性首次适应递减装箱（FFD）：大模块优先；单模块超过 cap 时自成一桶并标记 oversized。
function packBins(items, maxBytes) {
  const sorted = [...items].sort((a, b) => (b.size - a.size) || compareNames(a.name, b.name));
  const bins = [];
  for (const m of sorted) {
    const s = m.size ?? 0;
    let bin = bins.find((b) => !b.oversized && b.bytes + s <= maxBytes);
    if (!bin) {
      bin = { items: [], bytes: 0, oversized: s > maxBytes };
      bins.push(bin);
    }
    bin.items.push(m);
    bin.bytes += s;
  }
  return bins;
}

// 共享模块按“路由引用集合相交 / 存在依赖边”做亲和连通簇，簇内再装箱。
// 这样 chart-core 与 realtime 聚在图表域，form-kit 留在表单域，不会混成一个大公共块。
function packSharedClusters(items, maxBytes, byName, ownersByName) {
  const names = new Set(items.map((m) => m.name));
  const adj = new Map(items.map((m) => [m.name, new Set()]));
  const link = (a, b) => {
    if (!names.has(a) || !names.has(b)) return;
    adj.get(a).add(b); adj.get(b).add(a);
  };
  for (const m of items) {
    const om = ownersByName.get(m.name) ?? [];
    for (const o of items) {
      if (o.name === m.name) continue;
      const oo = ownersByName.get(o.name) ?? [];
      if (om.some((r) => oo.includes(r))) link(m.name, o.name);
      if ((m.deps ?? []).includes(o.name) || (o.deps ?? []).includes(m.name)) link(m.name, o.name);
    }
  }
  const bins = [];
  const seen = new Set();
  for (const seed of [...items].sort((a, b) => compareNames(a.name, b.name))) {
    if (seen.has(seed.name)) continue;
    const comp = [];
    const stack = [seed.name];
    while (stack.length) {
      const n = stack.pop();
      if (seen.has(n)) continue;
      seen.add(n);
      comp.push(byName.get(n));
      for (const x of adj.get(n)) if (!seen.has(x)) stack.push(x);
    }
    bins.push(...packBins(comp, maxBytes));
  }
  return bins;
}

function chunkFromBin(id, kind, bin, { phase = null, route = null, gzipRatio }) {
  const names = bin.items.map((m) => m.name).sort(compareNames);
  const gzip = bin.items.reduce(
    (a, m) => a + (Number.isFinite(m.gzip) ? m.gzip : estimateGzip(Math.max(0, m.size ?? 0), gzipRatio)),
    0,
  );
  return {
    id,
    kind, // main | shared | route
    phase, // initial（首屏关键）| lazy
    route, // route 块所属路由
    names,
    size: bin.bytes,
    gzip: Math.round(gzip),
    oversized: !!bin.oversized,
  };
}

/**
 * 路由感知分块规划（确定性：同一依赖图构建任意次、输入顺序任意，输出 deepEqual）。
 *
 * @param {Array<{name:string,deps?:string[],dynamicDeps?:string[],size?:number,gzip?:number,routes?:string[],dynamic?:boolean}>} inputModules
 * @param {Object} [options]
 * @param {string|object} [options.network] 网络剖面名或 {bandwidthBps,handshakeMs}
 * @param {string[]} [options.entry] 应用引导/壳模块名（首屏必然加载）
 * @param {Object<string,string[]>} [options.routes] 路由名 -> 入口页面模块名列表
 * @param {string[]} [options.firstScreenRoutes] 首屏路由，默认排序后的第一个路由
 * @param {number} [options.maxBytes] 块硬上限，默认 2×g*
 * @param {Object} [options.shared] 覆盖 SHARED_POLICY
 * @param {number} [options.firstScreenBudgetBytes] 首屏体积预算
 * @param {number} [options.gzipRatio] gzip 估算压缩率
 */
export function planChunks(inputModules, options = {}) {
  // 关键确定性保证 1：模块按名排序，输出不依赖调用方插入顺序
  const modules = [...inputModules].sort((a, b) => compareNames(a.name, b.name));
  const byName = new Map(modules.map((m) => [m.name, m]));

  const gran = deriveGranularity(options.network ?? DEFAULT_NETWORK, options.granularity ?? {});
  const maxBytes = options.maxBytes ?? gran.maxBytes;
  const policy = { ...SHARED_POLICY, ...(options.shared ?? {}) };
  const gzipRatio = options.gzipRatio ?? DEFAULT_GZIP_RATIO;
  const budgetBytes = options.firstScreenBudgetBytes ?? FIRST_SCREEN_BUDGET_BYTES;

  // ---- 路由种子（options.routes 与模块自带 routes 合并）----
  const routeSeeds = new Map();
  const addSeeds = (r, seeds) => {
    if (!routeSeeds.has(r)) routeSeeds.set(r, new Set());
    for (const s of seeds) routeSeeds.get(r).add(s);
  };
  if (options.routes) for (const [r, seeds] of Object.entries(options.routes)) addSeeds(r, seeds);
  for (const m of modules) for (const r of m.routes ?? []) addSeeds(r, [m.name]);
  const routeNames = [...routeSeeds.keys()].sort(compareNames);

  const entrySeeds = new Set(options.entry ?? []);
  const entryClosure = closureFrom(entrySeeds, byName);
  const routeClosure = new Map(routeNames.map((r) => [r, closureFrom(routeSeeds.get(r), byName)]));

  const firstRoutes = options.firstScreenRoutes ?? (routeNames.length ? [routeNames[0]] : []);
  for (const r of firstRoutes) {
    if (!routeSeeds.has(r)) throw new RangeError(`firstScreenRoutes 含未知路由: ${r}`);
  }
  const firstScreenModules = new Set(entryClosure);
  for (const r of firstRoutes) for (const n of routeClosure.get(r)) firstScreenModules.add(n);

  // ---- 每个模块被哪些路由的闭包引用 ----
  const ownersByName = new Map(modules.map((m) => [m.name, []]));
  const unknownDeps = new Set();
  for (const m of modules) {
    for (const d of [...(m.deps ?? []), ...(m.dynamicDeps ?? [])]) {
      if (!byName.has(d)) unknownDeps.add(d);
    }
  }
  for (const r of routeNames) {
    for (const n of routeClosure.get(r)) {
      if (ownersByName.has(n)) ownersByName.get(n).push(r);
    }
  }
  for (const list of ownersByName.values()) list.sort(compareNames);

  // ---- 分类与分桶 ----
  const mainItems = [];
  const sharedInitialItems = [];
  const sharedLazyItems = [];
  const routeCopies = new Map(routeNames.map((r) => [r, []]));
  const copyCount = new Map();
  const warnings = [];

  if (unknownDeps.size) {
    warnings.push(`依赖图中存在未声明为模块的依赖: ${[...unknownDeps].sort(compareNames).join(', ')}`);
  }

  const addRouteCopy = (r, m) => {
    routeCopies.get(r).push(m);
    copyCount.set(m.name, (copyCount.get(m.name) ?? 0) + 1);
  };

  for (const m of modules) {
    const owners = ownersByName.get(m.name) ?? [];
    if (entryClosure.has(m.name)) {
      mainItems.push(m); // 引导/壳/首屏基础库：初始 main 块
      continue;
    }
    if (owners.length === 0) {
      mainItems.push(m);
      warnings.push(`模块 ${m.name} 不在任何路由闭包或入口中，已归入 main`);
      continue;
    }
    const isShared = owners.length >= policy.minRoutes && (m.size ?? 0) >= policy.minBytes;
    if (isShared) {
      if (firstScreenModules.has(m.name)) sharedInitialItems.push(m);
      else sharedLazyItems.push(m);
    } else {
      // 路由独占模块归该路由；低于体积门限的共享模块按引用路由复制（策略允许的取舍）
      for (const r of owners) addRouteCopy(r, m);
    }
  }

  // ---- 装箱成块（顺序即确定性来源：main -> shared-initial -> shared-lazy -> 各路由）----
  const descriptors = [];
  const addBins = (bins, kind, prefix, extra = {}) => {
    for (const bin of bins) descriptors.push({ kind, prefix, bin, ...extra });
  };
  addBins(packBins(mainItems, maxBytes), 'main', 'main');
  addBins(packSharedClusters(sharedInitialItems, maxBytes, byName, ownersByName), 'shared', 'shared-initial', { phase: 'initial' });
  addBins(packSharedClusters(sharedLazyItems, maxBytes, byName, ownersByName), 'shared', 'shared-lazy', { phase: 'lazy' });
  for (const r of routeNames) {
    const items = routeCopies.get(r) ?? [];
    if (!items.length) continue;
    addBins(packBins(items, maxBytes), 'route', `route-${slug(r)}`, { route: r });
  }

  const idCounter = new Map();
  const chunks = descriptors.map((d) => {
    const n = (idCounter.get(d.prefix) ?? 0) + 1;
    idCounter.set(d.prefix, n);
    return chunkFromBin(`${d.prefix}-${n}`, d.kind, d.bin, {
      phase: d.phase ?? null,
      route: d.route ?? null,
      gzipRatio,
    });
  });

  // ---- 首屏关键块集合（按构造精确：main + initial shared + 首屏路由块）----
  const firstRouteSet = new Set(firstRoutes);
  const firstScreenChunks = chunks.filter(
    (c) => c.kind === 'main' || (c.kind === 'shared' && c.phase === 'initial') || (c.kind === 'route' && firstRouteSet.has(c.route)),
  );
  const firstScreenChunkIds = firstScreenChunks.map((c) => c.id).sort(compareNames);
  const firstScreenBytes = firstScreenChunks.reduce((a, c) => a + c.size, 0);
  const firstScreenGzip = firstScreenChunks.reduce((a, c) => a + c.gzip, 0);

  // ---- 每条路由的加载块（报表用：main 必载 + 本路由块 + 含其闭包模块的 shared 块）----
  const routes = routeNames.map((r) => {
    const closure = routeClosure.get(r);
    const ids = chunks
      .filter((c) => c.kind === 'main' || c.route === r || (c.kind === 'shared' && c.names.some((n) => closure.has(n))))
      .map((c) => c.id)
      .sort(compareNames);
    const bytes = chunks.filter((c) => ids.includes(c.id)).reduce((a, c) => a + c.size, 0);
    return { route: r, moduleCount: closure.size, chunkIds: ids, bytes };
  });

  // ---- 统计与告警 ----
  const uniqueBytes = modules.reduce((a, m) => a + (m.size ?? 0), 0);
  const emittedBytes = chunks.reduce((a, c) => a + c.size, 0);
  const duplicated = [...copyCount.entries()]
    .filter(([, n]) => n > 1)
    .map(([name, copies]) => ({ name, copies, extraBytes: (byName.get(name)?.size ?? 0) * (copies - 1) }))
    .sort((a, b) => b.extraBytes - a.extraBytes || compareNames(a.name, b.name));
  const oversized = chunks.filter((c) => c.oversized).map((c) => ({ id: c.id, names: c.names, size: c.size, maxBytes }));
  for (const o of oversized) {
    warnings.push(
      `块 ${o.id}（${o.names.join(', ')}）体积 ${o.size}B 超过上限 ${o.maxBytes}B：模块级不可再分，应改子路径导入/树摇或进一步懒加载`,
    );
  }

  return {
    version: 1,
    network: gran.network,
    granularity: { targetBytes: gran.targetBytes, maxBytes, minBytes: gran.minBytes },
    policy: { ...policy },
    budgetBytes,
    routes,
    chunks,
    firstScreen: {
      routes: firstRoutes,
      chunkIds: firstScreenChunkIds,
      chunkCount: firstScreenChunkIds.length,
      bytes: firstScreenBytes,
      gzip: firstScreenGzip,
      budgetBytes,
      ok: firstScreenBytes <= budgetBytes,
    },
    totals: {
      moduleCount: modules.length,
      chunkCount: chunks.length,
      uniqueBytes,
      emittedBytes,
      duplicationExtraBytes: emittedBytes - uniqueBytes,
    },
    duplicated,
    oversized,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// 参考场景：还原题述应用
// 原始主包 3.03 MB（单块），其中三个首屏用不到的图表库合计 1.35 MB；
// 8 条路由；公共基础库进入口，图表域共享库走按需 shared，realtime 为多处动态引用的反例模块。
// ---------------------------------------------------------------------------

const KB = 1000;

export const REFERENCE_NETWORK = DEFAULT_NETWORK;
export const REFERENCE_ENTRY = ['app-shell'];
export const REFERENCE_ROUTES = Object.freeze({
  home: ['home-page', 'home-banner', 'feed-list'],
  dashboard: ['dashboard-page', 'chart-wrap'],
  analytics: ['analytics-page'],
  reports: ['reports-page', 'report-table'],
  settings: ['settings-page'],
  profile: ['profile-page', 'avatar-upload'],
  login: ['login-page'],
  search: ['search-page', 'search-index'],
});

export const REFERENCE_MODULES = Object.freeze([
  // 应用引导与首屏基础（入口闭包 -> main 初始块）
  { name: 'app-shell', size: 32 * KB, deps: ['runtime', 'router', 'store', 'request', 'ui-kit', 'i18n', 'theme'] },
  { name: 'runtime', size: 120 * KB, deps: [] },
  { name: 'router', size: 18 * KB, deps: ['runtime'] },
  { name: 'store', size: 24 * KB, deps: ['runtime'] },
  { name: 'request', size: 16 * KB, deps: ['runtime'] },
  { name: 'utils', size: 64 * KB, deps: [] },
  { name: 'i18n', size: 40 * KB, deps: ['utils'] },
  { name: 'theme', size: 28 * KB, deps: ['utils'] },
  { name: 'ui-kit', size: 180 * KB, deps: ['utils', 'i18n', 'theme'] },
  { name: 'form-kit', size: 80 * KB, deps: ['ui-kit', 'utils'] },
  // 首屏（home）页面与组件
  { name: 'home-page', size: 40 * KB, deps: ['ui-kit', 'store', 'request', 'i18n', 'date-fmt'] },
  { name: 'home-banner', size: 24 * KB, deps: ['ui-kit', 'theme'] },
  { name: 'feed-list', size: 56 * KB, deps: ['ui-kit', 'request', 'store'] },
  // 三个首屏用不到的图表库（旧主包臃肿来源）
  { name: 'chart-echarts', size: 900 * KB, deps: [] },
  { name: 'chart-d3', size: 260 * KB, deps: [] },
  { name: 'chart-chartjs', size: 190 * KB, deps: [] },
  // 图表域公共层与多处动态引用的实时模块（反例）
  { name: 'chart-core', size: 140 * KB, deps: ['utils'] },
  { name: 'chart-wrap', size: 30 * KB, deps: ['chart-core', 'ui-kit'] },
  { name: 'realtime', size: 48 * KB, deps: ['request', 'utils'], dynamic: true },
  // 小体积共享工具（低于 20KB 门限 -> 按路由复制）
  { name: 'date-fmt', size: 12 * KB, deps: [] },
  // 各路由页面
  { name: 'dashboard-page', size: 60 * KB, deps: ['ui-kit', 'chart-echarts', 'chart-core', 'chart-wrap', 'date-fmt'], dynamicDeps: ['realtime'] },
  { name: 'analytics-page', size: 55 * KB, deps: ['ui-kit', 'chart-d3', 'chart-core'], dynamicDeps: ['realtime'] },
  { name: 'reports-page', size: 70 * KB, deps: ['ui-kit', 'chart-chartjs', 'chart-core', 'report-table'] },
  { name: 'report-table', size: 80 * KB, deps: ['ui-kit'] },
  { name: 'settings-page', size: 50 * KB, deps: ['ui-kit', 'form-kit', 'date-fmt'] },
  { name: 'profile-page', size: 45 * KB, deps: ['ui-kit', 'avatar-upload'] },
  { name: 'avatar-upload', size: 60 * KB, deps: ['ui-kit', 'image-crop'] },
  { name: 'image-crop', size: 90 * KB, deps: ['ui-kit'] },
  { name: 'login-page', size: 30 * KB, deps: ['ui-kit', 'form-kit', 'auth'] },
  { name: 'auth', size: 24 * KB, deps: ['request', 'store'] },
  { name: 'search-page', size: 55 * KB, deps: ['ui-kit', 'search-index'] },
  { name: 'search-index', size: 120 * KB, deps: ['utils'] },
]);

export const REFERENCE_OPTIONS = Object.freeze({
  network: REFERENCE_NETWORK,
  entry: REFERENCE_ENTRY,
  routes: REFERENCE_ROUTES,
  firstScreenRoutes: ['home'],
  firstScreenBudgetBytes: FIRST_SCREEN_BUDGET_BYTES,
});

// 构建参考场景的分块计划（每次调用都重新构建依赖图 -> 可验证确定性）
export function buildReferencePlan() {
  return planChunks(REFERENCE_MODULES.map((m) => ({ ...m, deps: [...(m.deps ?? [])] })), {
    ...REFERENCE_OPTIONS,
    routes: Object.fromEntries(Object.entries(REFERENCE_ROUTES).map(([r, s]) => [r, [...s]])),
  });
}
