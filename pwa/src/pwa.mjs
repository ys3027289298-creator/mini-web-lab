
// PWA：缓存策略、版本、更新提示、离线兜底
//
// 本模块分两层：
//   1) 题面既有的五个小函数（pickStrategy / cacheName / staleCaches /
//      shouldPrompt / fallback）保持原行为与原测试不变；
//   2) 本次验收补齐的确定性决策内核：资源分类与隐私门、缓存范围覆盖率、
//      老版本最后活跃截止、容量配额 × 比例与 LRU 淘汰、登出清用户缓存、
//      两种更新方式的延迟/打断度量与排序，以及一个可注入 Cache/fetch 的
//      策略路由器（静态 cache-first / 接口 network-first 回退 / 导航
//      network-first），与 scenario.mjs 的清单回放同构。

export function pickStrategy(req) {
  if (req.method !== 'GET') return 'network-only';
  if (req.type === 'navigate') return 'network-first';
  if (req.url.includes('/assets/')) return 'cache-first';
  if (req.url.includes('/api/')) return 'network-first';
  return 'stale-while-revalidate';
}

// 版本化缓存：新版本上线要清掉旧缓存，否则用户永远拿旧资源
export function cacheName(prefix, version) {
  return `${prefix}-v${version}`;
}

export function staleCaches(existing, { prefix, version }) {
  const cur = cacheName(prefix, version);
  return existing.filter((n) => n.startsWith(prefix + '-') && n !== cur);
}

// 更新提示：有新版本且用户正在使用，才提示
export function shouldPrompt({ hasUpdate, userActive, lastPromptAt, now, minIntervalMs = 3600000 }) {
  if (!hasUpdate) return false;
  if (!userActive) return false;
  if (typeof lastPromptAt === 'number' && now - lastPromptAt < minIntervalMs) return false;
  return true;
}

// 离线兜底：网络失败时返回缓存或兜底页
export function fallback(cacheHit, offlinePage) {
  if (cacheHit) return { source: 'cache', body: cacheHit };
  if (offlinePage) return { source: 'offline', body: offlinePage };
  return { source: 'none', body: null };
}

// ===========================================================================
// 资源分类、缓存键与隐私边界
// ===========================================================================

export const RESOURCE_KIND = Object.freeze({
  WRITE: 'write',        // 非 GET/HEAD：不缓存
  NAVIGATE: 'navigate',  // 页面导航文档 / 外壳
  STATIC: 'static',      // 带 hash 的静态资源（/assets/）
  API: 'api',            // 接口数据（/api/）
  OTHER: 'other',        // 其余 GET 资源（SWR）
});

export const CACHE_STORE = Object.freeze({
  VERSION: 'version', // 公共版本缓存 <prefix>-v<N>
  USER: 'user',       // 带用户标识的缓存 <prefix>-v<N>-user-<ownerId>
  NONE: 'none',       // 不入库
});

/** 去掉 fragment；query 保留（接口缓存键需要区分参数）。 */
export function normalizeUrl(url) {
  if (url === undefined || url === null) return '';
  const s = String(url);
  const h = s.indexOf('#');
  return h === -1 ? s : s.slice(0, h);
}

/** 缓存决策/回放用的资源全键：METHOD + 归一化 URL。 */
export function resourceKey(req = {}) {
  const method = String(req.method || 'GET').toUpperCase();
  return `${method} ${normalizeUrl(req.url)}`;
}

function pathnameOf(url) {
  try {
    return new URL(url, 'https://app.local/').pathname;
  } catch {
    return String(url || '');
  }
}

// 明确属于用户隐私数据的接口路径（容忍 /api/v1 之类版本段）。
const USER_SCOPED_PATH_RE = /^\/api\/(?:v\d+\/)?(?:users\/me|account|orders(?:\/|$)|checkout(?:\/|$)|addresses(?:\/|$)|profile(?:\/|$)|cart(?:\/|$)|user(?:\/|$))/;

/**
 * 资源是否带用户标识 / 隐私数据：
 * 显式 userScoped、带 ownerId，或命中用户域接口路径。
 * 隐私数据可以进「按用户隔离的缓存」，但登出必须整池清掉（见 planLogoutCleanup）。
 */
export function isUserScopedResource(resource = {}) {
  if (resource.userScoped === true) return true;
  if (resource.ownerId) return true;
  return USER_SCOPED_PATH_RE.test(pathnameOf(resource.url));
}

/**
 * 响应缓存策略门：只有 no-store（以及显式 cache: 'no-store'）禁止入库；
 * no-cache 表示用前回源校验，仍然可以缓存作离线回退。
 */
export function cacheAllowsStorage(cacheControl) {
  if (!cacheControl) return true;
  return !/\bno-store\b/i.test(String(cacheControl));
}

/**
 * 资源分类：策略字符串直接复用 pickStrategy（保证与既有五条规则完全一致），
 * 再补上 kind / 隐私标记 / 应落哪个缓存池。
 */
export function classifyResource(req = {}) {
  const strategy = pickStrategy(req);
  const userScoped = isUserScopedResource(req);
  if (strategy === 'network-only') {
    return { kind: RESOURCE_KIND.WRITE, strategy, cacheable: false, userScoped: false, store: CACHE_STORE.NONE };
  }
  if (strategy === 'cache-first') {
    // /assets/ 静态资源都是公共的（带内容 hash，不可变），不按用户隔离
    return { kind: RESOURCE_KIND.STATIC, strategy, cacheable: true, userScoped: false, store: CACHE_STORE.VERSION };
  }
  if (req.type === 'navigate' || strategy === 'network-first' && String(req.url || '').includes('/api/')) {
    if (req.type === 'navigate') {
      return { kind: RESOURCE_KIND.NAVIGATE, strategy, cacheable: true, userScoped: false, store: CACHE_STORE.VERSION };
    }
    return { kind: RESOURCE_KIND.API, strategy, cacheable: true, userScoped, store: userScoped ? CACHE_STORE.USER : CACHE_STORE.VERSION };
  }
  return { kind: RESOURCE_KIND.OTHER, strategy, cacheable: true, userScoped, store: userScoped ? CACHE_STORE.USER : CACHE_STORE.VERSION };
}

/** 按用户隔离的版本缓存名：app-v5-user-u-88。 */
export function userCacheName(prefix, version, ownerId) {
  return `${cacheName(prefix, version)}-user-${ownerId}`;
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 解析缓存名里的版本号；非本前缀版本缓存返回 null。 */
export function versionOfCacheName(name, prefix) {
  const m = new RegExp(`^${escapeRegExp(prefix)}-v(\\d+)(?:-|$)`).exec(String(name));
  return m ? Number(m[1]) : null;
}

/**
 * 版本激活时要删的全部旧版本缓存：
 * 与 staleCaches 的区别是它认 `<prefix>-v<N>` 之后的后缀
 * （如 `-user-u-88`），所以旧版本的用户隔离缓存也一并列出；
 * 当前版本主缓存与当前版本用户缓存不在列表里。
 */
export function staleVersionCaches(existing, { prefix, version }) {
  const currentMain = cacheName(prefix, version);
  return existing.filter((n) => {
    if (n === currentMain) return false;
    const v = versionOfCacheName(n, prefix);
    return v !== null && v !== version;
  });
}

/** 列出属于某个用户标识的全部缓存（跨版本；登出时全删）。 */
export function cachesForOwner(existing, ownerId) {
  const re = new RegExp(`-user-${escapeRegExp(ownerId)}(?:-|$)`);
  return existing.filter((n) => re.test(String(n)));
}

/** 登出清理计划：删掉该用户的所有隔离缓存，返回删除清单。 */
export function planLogoutCleanup(existingCaches, { ownerId }) {
  const deleteCaches = cachesForOwner(existingCaches, ownerId).slice().sort();
  return { ownerId, deleteCaches, deleteCount: deleteCaches.length };
}

/**
 * 版本切换计划（新版本激活那一刻）：
 *  - deleteCaches：全部旧版本缓存（含旧版用户缓存）——题面硬规则；
 *  - dormantClients：最后活跃早于保留截止线的老版本客户端，
 *    它们的旧缓存本就不必保留（截止线由 last-active 分布导出，见 scenario）。
 */
export function planVersionSwitch({ existingCaches, prefix, version, oldClients = [], retentionCutoffMs = 0 }) {
  const deleteCaches = staleVersionCaches(existingCaches, { prefix, version }).slice().sort();
  const dormantClients = oldClients
    .filter((c) => typeof c.lastActiveAgoMs === 'number' && c.lastActiveAgoMs > retentionCutoffMs)
    .map((c) => ({ clientId: c.clientId, lastActiveAgoMs: c.lastActiveAgoMs }))
    .sort((a, b) => a.clientId.localeCompare(b.clientId));
  return {
    currentCache: cacheName(prefix, version),
    deleteCaches,
    deleteCount: deleteCaches.length,
    retentionCutoffMs,
    dormantClients,
    dormantCount: dormantClients.length,
  };
}

// ===========================================================================
// 缓存范围：离线可用页面数 / 总页面数
// ===========================================================================

/**
 * 单个页面在给定缓存快照（可用资源 id 集合）下是否离线可用。
 * 页面 deps 是资源清单里的资源 id；外壳或任一必需依赖缺失即不可用
 * （详情页缺接口数据就是「有壳没内容」白屏）。
 */
export function pageOfflineReady(page, availableIds) {
  const have = availableIds instanceof Set ? availableIds : new Set(availableIds || []);
  const missing = (page.deps || []).filter((id) => !have.has(id));
  return { pageId: page.id, ready: missing.length === 0, missing };
}

/** 覆盖率 = 离线可用页面数 / 总页面数；并单独报核心路径覆盖率。 */
export function evaluateCoverage(pages, availableIds) {
  const rows = pages.map((p) => ({ ...pageOfflineReady(p, availableIds), core: !!p.core }));
  const readyRows = rows.filter((r) => r.ready);
  const coreRows = rows.filter((r) => r.core);
  const coreReadyRows = coreRows.filter((r) => r.ready);
  const ratioOf = (n, d) => (d === 0 ? 0 : n / d);
  return {
    totalPages: pages.length,
    readyPages: readyRows.length,
    coverageRatio: ratioOf(readyRows.length, pages.length),
    coreTotal: coreRows.length,
    coreReady: coreReadyRows.length,
    coreCoverageRatio: ratioOf(coreReadyRows.length, coreRows.length),
    rows,
  };
}

/**
 * 缓存范围规划：只把「目标页面（默认核心路径）的依赖」纳入保证缓存范围。
 * 每个资源给出确定性决策：cache / store（version|user|none）/ strategy / 原因。
 * 不在核心路径依赖里的资源（如帮助页文档、无界预取）不进保证范围，
 * 由容量 LRU 与访问时 opportunistic 缓存处理。
 */
export function planCacheScope(manifest, { scope = 'core' } = {}) {
  const pages = manifest.pages || [];
  const resources = manifest.resources || [];
  const targetPages = scope === 'all' ? pages : pages.filter((p) => p.core);
  const needed = new Set();
  for (const p of targetPages) for (const depId of p.deps || []) needed.add(depId);

  const decisions = resources.map((r) => {
    const cls = classifyResource({ method: r.method || 'GET', type: r.type, url: r.url, userScoped: r.userScoped, ownerId: r.ownerId });
    const storageAllowed = cacheAllowsStorage(r.cacheControl);
    const inScope = needed.has(r.id);
    const cache = inScope && cls.cacheable && storageAllowed;
    let reason;
    if (!inScope) reason = 'outside-scope';
    else if (cls.strategy === 'network-only') reason = 'write-method-not-cached';
    else if (!storageAllowed) reason = 'no-store-not-cached';
    else reason = `core-dep:${cls.strategy}->${cls.store}`;
    return {
      id: r.id,
      key: resourceKey(r),
      url: normalizeUrl(r.url),
      method: String(r.method || 'GET').toUpperCase(),
      kind: cls.kind,
      strategy: cls.strategy,
      userScoped: cls.userScoped,
      ownerId: r.ownerId || null,
      cacheControl: r.cacheControl || null,
      bytes: r.bytes || 0,
      inScope,
      cache,
      store: cache ? cls.store : CACHE_STORE.NONE,
      reason,
    };
  });

  const cached = decisions.filter((d) => d.cache);
  return {
    scope,
    targetPageIds: targetPages.map((p) => p.id),
    decisions,
    cachedIds: cached.map((d) => d.id),
    cachedKeys: cached.map((d) => d.key),
    userCachedIds: cached.filter((d) => d.store === CACHE_STORE.USER).map((d) => d.id),
    publicCachedIds: cached.filter((d) => d.store === CACHE_STORE.VERSION).map((d) => d.id),
    cachedBytes: cached.reduce((s, d) => s + d.bytes, 0),
  };
}

// ===========================================================================
// 版本切换时机：老版本客户端最后活跃分布 → 保留截止线
// ===========================================================================

/** 最近秩百分位（nearest-rank）：排序后第 ceil(p·n) 个（1 基）。 */
export function percentileNearestRank(sortedSamples, p) {
  const s = [...sortedSamples].filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (s.length === 0) throw new RangeError('percentile 需要至少一个样本');
  if (!(p > 0 && p <= 1)) throw new RangeError('p 必须在 (0,1]');
  const rank = Math.ceil(p * s.length);
  return s[rank - 1];
}

/**
 * 版本切换时机数字：老版本客户端「距上次活跃的时长」样本的 p90。
 * 含义：90% 的老客户端在该时长内会回来；超过截止线仍未活跃的视为
 * 长期不打开，其旧缓存不必保留（可在激活/回收时清掉）。
 */
export function retentionCutoffFromLastActive(samplesMs, { quantile = 0.9 } = {}) {
  return percentileNearestRank(samplesMs, quantile);
}

// ===========================================================================
// 容量上限：站点配额 × 比例；超限按最久未用淘汰（全序 tiebreak 保证确定性）
// ===========================================================================

/** 容量上限 = 浏览器分配给单个站点的配额 × 取用比例。 */
export function capacityCapBytes(quotaBytes, ratio = 0.5) {
  if (!Number.isFinite(quotaBytes) || quotaBytes <= 0) throw new RangeError('quotaBytes 必须是正数');
  if (!Number.isFinite(ratio) || ratio <= 0 || ratio > 1) throw new RangeError('ratio 必须在 (0,1]');
  return Math.floor(quotaBytes * ratio);
}

export function sumBytes(entries) {
  return (entries || []).reduce((s, e) => s + (e.bytes || 0), 0);
}

const keyCompare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * LRU 淘汰计划（纯函数）：entries 形如 { key, bytes, lastUsedAt }。
 * 按 (lastUsedAt 升序, key 升序) 从最久未用开始淘汰，直到总字节 ≤ capBytes。
 * 同刻 / 同序由 key 全序裁决，同一清单重放两次结果逐键一致。
 */
export function lruEvictionPlan(entries, capBytes) {
  if (!Number.isFinite(capBytes) || capBytes < 0) throw new RangeError('capBytes 必须是非负数');
  const ordered = (entries || [])
    .map((e) => ({ key: e.key, bytes: e.bytes || 0, lastUsedAt: e.lastUsedAt || 0 }))
    .sort((a, b) => (a.lastUsedAt - b.lastUsedAt) || keyCompare(a.key, b.key));

  const initialBytes = ordered.reduce((s, e) => s + e.bytes, 0);
  let total = initialBytes;
  const evictKeys = [];
  const evicted = new Set();
  for (const e of ordered) {
    if (total <= capBytes) break;
    evictKeys.push(e.key);
    evicted.add(e.key);
    total -= e.bytes;
  }
  const retainedKeys = ordered.map((e) => e.key).filter((k) => !evicted.has(k));
  return {
    capBytes,
    initialBytes,
    finalBytes: total,
    overCap: initialBytes > capBytes,
    evictKeys, // 最久未用 → 最先淘汰的顺序
    evictCount: evictKeys.length,
    evictedBytes: evictKeys.reduce((s, k) => {
      const e = ordered.find((x) => x.key === k);
      return s + (e ? e.bytes : 0);
    }, 0),
    retainedKeys: retainedKeys.slice().sort(keyCompare),
  };
}

/**
 * 极简 Map 型缓存存储（Cache Storage 的确定性替身 / 生产适配器原型）：
 * 记录字节数与 lastUsedAt，match 即触达 LRU 时间戳。
 */
export function createCacheStore({ now = () => 0 } = {}) {
  const entries = new Map();
  return {
    async match(key) {
      const e = entries.get(key);
      if (!e) return null;
      e.lastUsedAt = now();
      return e.value;
    },
    async put(key, value, meta = {}) {
      const bytes = meta.bytes ?? (value && typeof value === 'object' ? JSON.stringify(value).length : String(value ?? '').length);
      entries.set(key, { key, value, bytes, storedAt: now(), lastUsedAt: now(), ...meta });
      return true;
    },
    async delete(key) { return entries.delete(key); },
    has(key) { return entries.has(key); },
    keys() { return [...entries.keys()].sort(keyCompare); },
    entries() { return [...entries.values()]; },
    sizeBytes() { return sumBytes([...entries.values()]); },
    clear() { entries.clear(); },
  };
}

// ===========================================================================
// 策略路由器：把 pickStrategy 的分类变成可执行的离线/在线决策
// （与 scenario.mjs 的清单回放同一条策略口径）
// ===========================================================================

/**
 * 按资源类型执行缓存策略。deps：
 *   cache  — createCacheStore() 同形（match/put）
 *   fetch  —  async (req) => ({ ok, status, body, cacheControl, bytes })
 *   now    — 时钟（默认 Date.now，测试可注入）
 *   offlinePage — 导航且无缓存时的兜底页响应
 * 返回 { source: 'network'|'cache'|'offline'|'none', response, strategy }。
 */
export async function routeRequest(req, deps = {}) {
  const { cache, fetch: doFetch, offlinePage = null } = deps;
  const strategy = pickStrategy(req);
  const key = req.cacheKey || resourceKey(req);

  if (strategy === 'network-only') {
    const response = await doFetch(req);
    return { source: 'network', strategy, response };
  }

  if (strategy === 'cache-first') {
    const hit = cache ? await cache.match(key) : null;
    if (hit) return { source: 'cache', strategy, response: hit };
    const response = await doFetch(req);
    if (cache && response && response.ok !== false && cacheAllowsStorage(response.cacheControl)) {
      await cache.put(key, response, { bytes: response.bytes, kind: RESOURCE_KIND.STATIC });
    }
    return { source: 'network', strategy, response };
  }

  if (strategy === 'network-first') {
    try {
      const response = await doFetch(req);
      if (response && response.ok !== false) {
        const cls = classifyResource(req);
        if (cache && cls.cacheable && cacheAllowsStorage(response.cacheControl)) {
          await cache.put(key, response, {
            bytes: response.bytes,
            kind: cls.kind,
            store: cls.store,
            ownerId: req.ownerId || response.ownerId || null,
          });
        }
        return { source: 'network', strategy, response };
      }
      throw new Error(`bad response status ${response && response.status}`);
    } catch (err) {
      const hit = cache ? await cache.match(key) : null;
      if (hit) return { source: 'cache', strategy, response: hit, offline: true };
      if (req.type === 'navigate' && offlinePage) {
        return { source: 'offline', strategy, response: offlinePage };
      }
      return { source: 'none', strategy, response: null, error: String(err && err.message ? err.message : err) };
    }
  }

  // stale-while-revalidate：有缓存先给缓存；无缓存走网络并入库
  const hit = cache ? await cache.match(key) : null;
  if (hit) return { source: 'cache', strategy, response: hit };
  const response = await doFetch(req);
  if (cache && response && response.ok !== false && cacheAllowsStorage(response.cacheControl)) {
    await cache.put(key, response, { bytes: response.bytes, kind: RESOURCE_KIND.OTHER });
  }
  return { source: 'network', strategy, response };
}

// ===========================================================================
// 两种更新方式对照：更新延迟 + 打断次数 → 确定性排序
// ===========================================================================

export const UPDATE_MODE = Object.freeze({
  IMMEDIATE: 'immediate',       // skipWaiting + claim：新版本立即激活
  WAIT_TABS: 'wait-tabs',       // 等所有标签页关闭后激活
});

/**
 * 对两种更新方式的回放结果排序。
 * 主排序键为 (打断次数 asc, 更新延迟 asc, mode 字典序)：
 * 进行中任务被强制刷新打断会丢失已输入内容（不可逆），优先保证零打断；
 * 延迟是有界的（且受版本保留截止线约束），作为次级键。
 * 同时给出按加权代价 costMs = delay + interruptions × interruptionPenaltyMs
 * 的敏感性排序，便于在报告里对照「新鲜度优先」口径。
 */
export function rankUpdateStrategies(runs, { interruptionPenaltyMs = 24 * 3600 * 1000 } = {}) {
  const enriched = runs.map((r) => ({
    ...r,
    costMs: r.activationDelayMs + r.interruptions * interruptionPenaltyMs,
  }));
  const bySafety = enriched.slice().sort((a, b) =>
    (a.interruptions - b.interruptions)
    || (a.activationDelayMs - b.activationDelayMs)
    || keyCompare(a.mode, b.mode));
  const byCost = enriched.slice().sort((a, b) =>
    (a.costMs - b.costMs) || keyCompare(a.mode, b.mode));
  return {
    runs: enriched,
    ranked: bySafety,
    chosen: bySafety[0] || null,
    rankedByCost: byCost,
    chosenByCost: byCost[0] || null,
    interruptionPenaltyMs,
  };
}
