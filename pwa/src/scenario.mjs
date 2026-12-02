
// PWA 离线验收的「可执行规格」：固定资源清单 + 确定性回放 + 三个交付数字校准。
//
// 对应验收事故：断网后首页外壳能开、点商品详情白屏（只缓存了外壳/静态资源，
// 接口数据一条没缓存）；新版本上线旧缓存还在；缓存无上限会被浏览器整体回收。
//
// 本模块不使用 Math.random / Date.now / 真实定时器：所有时间来自清单里的
// 固定字段，任何函数对同一清单重放两次得到逐键一致的决策报告。
//
// 三个交付数字都由代码从清单/队列导出，而不是手写：
//   COVERAGE_RATIO        = 离线可用核心页面数 / 清单总页面数（8/10 = 0.8）
//   RETENTION_CUTOFF_MS   = 老版本客户端「最后活跃距部署时长」样本的 p90（= 7 天）
//   CAPACITY_CAP_BYTES    = 单站点配额 ORIGIN_QUOTA_BYTES × CAPACITY_RATIO(0.5)（= 128 MiB）
// 另对 immediate / wait-tabs 两种更新方式各回放一次，算更新延迟与打断次数并排序。

import {
  UPDATE_MODE,
  cacheName,
  userCacheName,
  capacityCapBytes,
  evaluateCoverage,
  lruEvictionPlan,
  planCacheScope,
  planLogoutCleanup,
  planVersionSwitch,
  rankUpdateStrategies,
  retentionCutoffFromLastActive,
} from './pwa.mjs';

const KiB = 1024;
const MiB = 1024 * KiB;
export const HOUR_MS = 3600 * 1000;
export const DAY_MS = 24 * HOUR_MS;

// ---------------------------------------------------------------------------
// 版本与配额口径
// ---------------------------------------------------------------------------

export const SCENARIO_PREFIX = 'shop-cache';
export const SCENARIO_VERSION = 5; // 本次上线的新版本 v5；线上老版本为 v4
export const SCENARIO_OWNER = 'u-88';

/**
 * 验收设备上 navigator.storage.estimate() 的固定配额夹具（256 MiB）。
 * 真机上该值由浏览器按磁盘/源策略给出；公式 cap = quota × ratio 不变。
 */
export const ORIGIN_QUOTA_BYTES = 256 * MiB;

/** 取用配额的一半作为应用自管上限：给 IndexedDB/localStorage 与浏览器
 *  压力回收预留另一半余量，避免触发浏览器「空间不足清掉整个缓存」。 */
export const CAPACITY_RATIO = 0.5;
export const CAPACITY_CAP_BYTES = capacityCapBytes(ORIGIN_QUOTA_BYTES, CAPACITY_RATIO);

/** SW 安装+激活的确定性耗时（immediate 方式的更新延迟下界）。 */
export const SW_ACTIVATE_DELAY_MS = 2_000;
export const DEPLOY_AT_MS = 0;

// ---------------------------------------------------------------------------
// 固定资源清单（一次核心路径走查涉及的全部资源）
//  type: navigate = 页面导航文档/外壳；其余按 URL 形态由 pickStrategy 分类。
//  bytes 为缓存占用估算；cacheControl 决定能否入库（no-store 禁入库）。
// ---------------------------------------------------------------------------

export const SCENARIO_RESOURCES = Object.freeze([
  // ---- 页面外壳 / 全局静态（cache-first，公共版本缓存）----
  { id: 'r-shell', type: 'navigate', method: 'GET', url: 'https://app.shop.test/index.html',
    bytes: 12 * KiB, cacheControl: 'no-cache', note: 'SPA 外壳/导航文档，network-first 离线回退' },
  { id: 'r-css', method: 'GET', url: 'https://cdn.shop.test/assets/app.a1b2.css',
    bytes: 180 * KiB, cacheControl: 'public, max-age=31536000, immutable', note: '首屏样式（hash）' },
  { id: 'r-js', method: 'GET', url: 'https://cdn.shop.test/assets/app.c3d4.js',
    bytes: 1240 * KiB, cacheControl: 'public, max-age=31536000, immutable', note: '首屏脚本（hash）' },
  { id: 'r-vendor', method: 'GET', url: 'https://cdn.shop.test/assets/chunk-vendor.e5f6.js',
    bytes: 860 * KiB, cacheControl: 'public, max-age=31536000, immutable', note: '第三方 vendor chunk' },
  { id: 'r-runtime', method: 'GET', url: 'https://cdn.shop.test/assets/runtime.7d2.js',
    bytes: 40 * KiB, cacheControl: 'public, max-age=31536000, immutable', note: 'webpack runtime' },
  { id: 'r-font', method: 'GET', url: 'https://cdn.shop.test/assets/fonts/brand.woff2',
    bytes: 120 * KiB, cacheControl: 'public, max-age=2592000', note: '品牌字体' },
  { id: 'r-icons', method: 'GET', url: 'https://cdn.shop.test/assets/icons.svg',
    bytes: 24 * KiB, cacheControl: 'public, max-age=604800', note: '图标雪碧图' },

  // ---- 核心页面图片（都在 /assets/ 下 → cache-first）----
  { id: 'p1-hero', method: 'GET', url: 'https://cdn.shop.test/assets/p/p-1001/hero.webp',
    bytes: 420 * KiB, cacheControl: 'public, max-age=604800', note: '详情页主图 LCP（事故页）' },
  { id: 'p1-g2', method: 'GET', url: 'https://cdn.shop.test/assets/p/p-1001/gallery-2.webp',
    bytes: 300 * KiB, cacheControl: 'public, max-age=604800' },
  { id: 'p1-g3', method: 'GET', url: 'https://cdn.shop.test/assets/p/p-1001/gallery-3.webp',
    bytes: 340 * KiB, cacheControl: 'public, max-age=604800' },
  { id: 'p1-g4', method: 'GET', url: 'https://cdn.shop.test/assets/p/p-1001/gallery-4.webp',
    bytes: 380 * KiB, cacheControl: 'public, max-age=604800' },
  { id: 'cat-banner', method: 'GET', url: 'https://cdn.shop.test/assets/c/cat-electronics/banner.webp',
    bytes: 260 * KiB, cacheControl: 'public, max-age=604800', note: '分类页头图' },
  { id: 'promo-banner', method: 'GET', url: 'https://cdn.shop.test/assets/promo/active.webp',
    bytes: 500 * KiB, cacheControl: 'public, max-age=300', note: '首页促销条图' },
  ...[1, 2, 3, 4, 5, 6].map((i) => ({
    id: `st-thumb-${i}`, method: 'GET',
    url: `https://cdn.shop.test/assets/c/electronics/thumb-${i}.webp`,
    bytes: 120 * KiB, cacheControl: 'public, max-age=604800', note: '分类/搜索结果缩略图',
  })),

  // ---- 公共接口数据（network-first + 缓存回退；落公共版本缓存）----
  { id: 'api-product', method: 'GET', url: 'https://app.shop.test/api/v1/products/p-1001',
    bytes: 48_000, cacheControl: 'public, max-age=300', note: '详情主数据（白屏事故缺失的内容）' },
  { id: 'api-reviews', method: 'GET', url: 'https://app.shop.test/api/v1/products/p-1001/reviews?page=1',
    bytes: 64_000, cacheControl: 'public, max-age=300', note: '详情评价列表' },
  { id: 'api-category', method: 'GET', url: 'https://app.shop.test/api/v1/categories/electronics',
    bytes: 36_000, cacheControl: 'public, max-age=600', note: '分类数据' },
  { id: 'api-search', method: 'GET', url: 'https://app.shop.test/api/v1/search?q=%E8%80%B3%E6%9C%BA',
    bytes: 52_000, cacheControl: 'public, max-age=120', note: '搜索结果' },
  { id: 'api-promotions', method: 'GET', url: 'https://app.shop.test/api/v1/promotions/active',
    bytes: 8_000, cacheControl: 'public, max-age=60', note: '首页促销' },

  // ---- 用户隐私接口（带 ownerId → 进用户隔离缓存，登出整池清）----
  { id: 'api-me', method: 'GET', url: 'https://app.shop.test/api/v1/account/me', ownerId: SCENARIO_OWNER,
    bytes: 6_000, cacheControl: 'private, max-age=30', note: '当前用户资料' },
  { id: 'api-cart', method: 'GET', url: 'https://app.shop.test/api/v1/cart/summary', ownerId: SCENARIO_OWNER,
    bytes: 12_000, cacheControl: 'private, max-age=10', note: '购物车摘要' },
  { id: 'api-checkout-quote', method: 'GET', url: 'https://app.shop.test/api/v1/checkout/quote', ownerId: SCENARIO_OWNER,
    bytes: 24_000, cacheControl: 'private, max-age=30', note: '结算报价/地址' },
  { id: 'api-addresses', method: 'GET', url: 'https://app.shop.test/api/v1/addresses', ownerId: SCENARIO_OWNER,
    bytes: 16_000, cacheControl: 'private, max-age=3600', note: '收货地址簿' },
  { id: 'api-orders', method: 'GET', url: 'https://app.shop.test/api/v1/orders?status=all', ownerId: SCENARIO_OWNER,
    bytes: 96_000, cacheControl: 'private, max-age=60', note: '订单列表' },
  { id: 'api-order-9001', method: 'GET', url: 'https://app.shop.test/api/v1/orders/o-9001', ownerId: SCENARIO_OWNER,
    bytes: 40_000, cacheControl: 'private, max-age=300', note: '订单详情（订单列表预取最近一单）' },

  // ---- 反例资源：no-store 与写请求一律不入库 ----
  { id: 'api-risk-challenge', method: 'GET', url: 'https://app.shop.test/api/v1/risk/challenge', ownerId: SCENARIO_OWNER,
    bytes: 4_000, cacheControl: 'no-store', note: '风控挑战：声明 no-store，禁止缓存' },
  { id: 'api-order-create', method: 'POST', url: 'https://app.shop.test/api/v1/orders', ownerId: SCENARIO_OWNER,
    bytes: 0, cacheControl: null, note: '下单写请求：network-only，永不缓存/去重' },

  // ---- 非核心页面自有内容（核心走查不访问 → 不在保证范围内）----
  { id: 'help-doc', method: 'GET', url: 'https://app.shop.test/assets/docs/help.html',
    bytes: 64 * KiB, cacheControl: 'public, max-age=86400', note: '帮助页文档（非核心）' },
  { id: 'about-doc', method: 'GET', url: 'https://app.shop.test/assets/docs/about.html',
    bytes: 48 * KiB, cacheControl: 'public, max-age=86400', note: '关于页文档（非核心）' },
]);

// ---------------------------------------------------------------------------
// 页面清单：10 个路由，其中 8 个核心路径（覆盖主购物旅程）
// 每个页面的 deps 是离线渲染它所必需的资源 id（外壳 + 静态 + 该页数据）。
// ---------------------------------------------------------------------------

const SHELL_AND_BUNDLES = ['r-shell', 'r-css', 'r-js', 'r-vendor', 'r-runtime', 'r-font', 'r-icons'];
const THUMBS = [1, 2, 3, 4, 5, 6].map((i) => `st-thumb-${i}`);

export const SCENARIO_PAGES = Object.freeze([
  { id: 'home', path: '/', core: true, visitEndAtMs: 120_000,
    deps: [...SHELL_AND_BUNDLES, 'api-promotions', 'promo-banner', 'cat-banner'] },
  { id: 'category', path: '/category/electronics', core: true, visitEndAtMs: 300_000,
    deps: [...SHELL_AND_BUNDLES, 'api-category', 'cat-banner', ...THUMBS] },
  { id: 'search', path: '/search?q=耳机', core: true, visitEndAtMs: 420_000,
    deps: [...SHELL_AND_BUNDLES, 'api-search', ...THUMBS] },
  { id: 'product-detail', path: '/products/p-1001', core: true, visitEndAtMs: 720_000,
    deps: [...SHELL_AND_BUNDLES, 'p1-hero', 'p1-g2', 'p1-g3', 'p1-g4', 'api-product', 'api-reviews'] },
  { id: 'cart', path: '/cart', core: true, visitEndAtMs: 900_000,
    deps: [...SHELL_AND_BUNDLES, 'api-cart'] },
  { id: 'checkout', path: '/checkout', core: true, visitEndAtMs: 1_200_000,
    deps: [...SHELL_AND_BUNDLES, 'api-checkout-quote', 'api-addresses'] },
  { id: 'order-list', path: '/orders', core: true, visitEndAtMs: 1_500_000,
    deps: [...SHELL_AND_BUNDLES, 'api-orders', 'api-order-9001'] },
  { id: 'profile', path: '/me', core: true, visitEndAtMs: 1_800_000,
    deps: [...SHELL_AND_BUNDLES, 'api-me', 'api-addresses'] },
  { id: 'help', path: '/help', core: false, visitEndAtMs: null,
    deps: [...SHELL_AND_BUNDLES, 'help-doc'] },
  { id: 'about', path: '/about', core: false, visitEndAtMs: null,
    deps: [...SHELL_AND_BUNDLES, 'about-doc'] },
]);

export const SCENARIO_MANIFEST = Object.freeze({ pages: SCENARIO_PAGES, resources: SCENARIO_RESOURCES });

/** 事故发生时的旧缓存快照：只有外壳 + 全局静态资源（题面复盘口径）。 */
export const LEGACY_SHELL_CACHED_IDS = Object.freeze([...SHELL_AND_BUNDLES]);

// ---------------------------------------------------------------------------
// 老版本客户端最后活跃队列（v4 客户端，部署 v5 时刻的距上次活跃时长样本，小时）
// 刻意排成有序网格：p90 最近秩 = 第 18 个 = 168h = 7 天。
// ---------------------------------------------------------------------------

export const OLD_CLIENT_LAST_ACTIVE_AGES_HOURS = Object.freeze(
  [1, 2, 3, 4, 5, 6, 8, 10, 12, 18, 24, 30, 36, 48, 60, 72, 96, 168, 336, 720],
);

export const OLD_CLIENTS = Object.freeze(
  OLD_CLIENT_LAST_ACTIVE_AGES_HOURS.map((h, i) => ({
    clientId: `old-client-${String(i + 1).padStart(2, '0')}`,
    version: 4,
    lastActiveAgoMs: h * HOUR_MS,
  })),
);

/** 版本切换时机数字：p90 最后活跃截止线 = 168h = 7 天。 */
export const RETENTION_CUTOFF_MS = retentionCutoffFromLastActive(
  OLD_CLIENT_LAST_ACTIVE_AGES_HOURS.map((h) => h * HOUR_MS), { quantile: 0.9 },
);

// ---------------------------------------------------------------------------
// 缓存名清单（模拟 caches.keys() 的一次快照，含跨版本/跨用户/无关前缀）
// ---------------------------------------------------------------------------

export const EXISTING_CACHE_NAMES = Object.freeze([
  cacheName(SCENARIO_PREFIX, 1),            // shop-cache-v1
  cacheName(SCENARIO_PREFIX, 2),            // shop-cache-v2
  cacheName(SCENARIO_PREFIX, 4),            // shop-cache-v4（线上老版本主缓存）
  userCacheName(SCENARIO_PREFIX, 4, SCENARIO_OWNER), // shop-cache-v4-user-u-88
  cacheName(SCENARIO_PREFIX, SCENARIO_VERSION),       // shop-cache-v5（当前主缓存）
  userCacheName(SCENARIO_PREFIX, SCENARIO_VERSION, SCENARIO_OWNER), // shop-cache-v5-user-u-88
  'other-app-v1',                           // 别的应用前缀，不得误删
]);

// ---------------------------------------------------------------------------
// 容量回放：核心范围条目（lastUsedAt 由页面走查时刻确定性导出）
// + 无界预取图片 80 张 × 2MiB（旧策略无上限预取造成的膨胀来源）。
// ---------------------------------------------------------------------------

export const PREFETCH_IMAGE_COUNT = 80;
export const PREFETCH_IMAGE_BYTES = 2 * MiB;
/** 预取突发发生在走查最前面的 0–59.25s，每张间隔 750ms（确定性网格）。 */
export const PREFETCH_LAST_USED_STEP_MS = 750;

export const PREFETCH_ENTRIES = Object.freeze(
  Array.from({ length: PREFETCH_IMAGE_COUNT }, (_, i) => ({
    key: `pf-img-${String(i + 1).padStart(3, '0')}`,
    resourceId: `pf-img-${String(i + 1).padStart(3, '0')}`,
    bytes: PREFETCH_IMAGE_BYTES,
    lastUsedAt: i * PREFETCH_LAST_USED_STEP_MS,
    origin: 'speculative-prefetch',
  })),
);

/**
 * 由清单 + 页面走查时刻表导出核心缓存条目的 LRU 时间戳：
 * 资源的 lastUsedAt = 依赖它的页面中最晚的 visitEndAt（共享外壳/包体
 * 被全部 8 个核心页面依赖 → 最后触达于 profile 走查结束 t=1800s 口径的 1_800_000ms）。
 */
export function buildCoreCacheEntries(scope) {
  const lastUsedByResource = new Map();
  for (const page of SCENARIO_PAGES) {
    if (page.visitEndAtMs == null) continue;
    for (const depId of page.deps || []) {
      const prev = lastUsedByResource.get(depId) ?? -Infinity;
      lastUsedByResource.set(depId, Math.max(prev, page.visitEndAtMs));
    }
  }
  return scope.decisions
    .filter((d) => d.cache)
    .map((d) => ({
      key: d.id, // 场景回放以资源 id 作为缓存条目键
      resourceId: d.id,
      bytes: d.bytes,
      lastUsedAt: lastUsedByResource.get(d.id) ?? 0,
      store: d.store,
      ownerId: d.ownerId,
      origin: 'core-scope',
    }));
}

export function buildLruEntries(scope) {
  return [...buildCoreCacheEntries(scope), ...PREFETCH_ENTRIES.map((e) => ({ ...e }))];
}

// ---------------------------------------------------------------------------
// 两种更新方式的标签页会话轨迹（部署时刻 t=0；时间为相对毫秒）
// 每个 criticalTask 表示「强制刷新会丢失已输入内容」的进行中任务。
// ---------------------------------------------------------------------------

export const TAB_SESSIONS = Object.freeze([
  {
    id: 'tab-checkout', clientId: SCENARIO_OWNER,
    openedAt: -3_600 * 1000, closedAt: 1_800 * 1000, // 部署前 1h 开，部署后 30min 关
    criticalTask: { kind: 'checkout-form', label: '结算页地址/卡号表单草稿', startAt: -120_000, endAt: 600_000 },
  },
  {
    id: 'tab-draft', clientId: SCENARIO_OWNER,
    openedAt: -7_200 * 1000, closedAt: 2_400 * 1000, // 部署前 2h 开，部署后 40min 关
    criticalTask: { kind: 'draft-editor', label: '评价长文草稿', startAt: -300_000, endAt: 1_200_000 },
  },
  {
    id: 'tab-browse', clientId: 'u-12',
    openedAt: -600 * 1000, closedAt: 900 * 1000,
    criticalTask: null,
  },
  {
    id: 'tab-orders', clientId: SCENARIO_OWNER,
    openedAt: -1_800 * 1000, closedAt: 7_200 * 1000,
    criticalTask: null, // 订单列表是浏览态，刷新无输入损失
  },
  {
    // 后台仪表盘标签：部署前 20h 打开，部署后整整 4 天才关闭（「几天不关标签页」）
    id: 'tab-dashboard', clientId: 'u-12',
    openedAt: -20 * HOUR_MS, closedAt: 96 * HOUR_MS,
    criticalTask: null,
  },
]);

/**
 * 回放一种更新方式：
 *  - immediate：部署后 SW_ACTIVATE_DELAY_MS 即激活；统计激活瞬间仍打开且
 *    有关键任务在进行的标签数 = 打断次数；
 *  - wait-tabs：新 SW 等待，直到轨迹中最后一个标签关闭才激活；
 *    激活发生在关闭点，没有存活标签 → 打断 0；延迟 = 最长标签驻留。
 */
export function simulateUpdateMode(mode, trace = TAB_SESSIONS, opts = {}) {
  const deployAt = opts.deployAtMs ?? DEPLOY_AT_MS;
  const immediateDelay = opts.immediateActivateDelayMs ?? SW_ACTIVATE_DELAY_MS;
  let activatedAt;
  if (mode === UPDATE_MODE.IMMEDIATE) {
    activatedAt = deployAt + immediateDelay;
  } else if (mode === UPDATE_MODE.WAIT_TABS) {
    activatedAt = Math.max(...trace.map((t) => t.closedAt));
  } else {
    throw new RangeError(`未知更新方式: ${mode}`);
  }

  const interruptedTabs = [];
  for (const tab of trace) {
    const open = tab.openedAt <= activatedAt && activatedAt <= tab.closedAt;
    const task = tab.criticalTask;
    const taskActive = !!task && task.startAt <= activatedAt && activatedAt <= task.endAt;
    if (open && taskActive) {
      interruptedTabs.push({ tabId: tab.id, clientId: tab.clientId, taskKind: task.kind, label: task.label });
    }
  }
  return {
    mode,
    activatedAt,
    activationDelayMs: activatedAt - deployAt,
    interruptions: interruptedTabs.length,
    interruptedTabs,
    oldCacheDeletedAt: activatedAt,
  };
}

/** 两种方式各回放一次，按 (打断次数, 更新延迟) 确定性排序。 */
export function runUpdateComparison(trace = TAB_SESSIONS) {
  const runs = [
    simulateUpdateMode(UPDATE_MODE.IMMEDIATE, trace),
    simulateUpdateMode(UPDATE_MODE.WAIT_TABS, trace),
  ];
  const ranking = rankUpdateStrategies(runs);
  return {
    runs: ranking.runs,
    ranked: ranking.ranked,
    chosen: ranking.chosen,
    rankedByCost: ranking.rankedByCost,
    chosenByCost: ranking.chosenByCost,
    interruptionPenaltyMs: ranking.interruptionPenaltyMs,
  };
}

// ---------------------------------------------------------------------------
// 事故复现：详情页离线渲染判定（外壳在不在 + 接口数据齐不齐）
// ---------------------------------------------------------------------------

/**
 * 模拟断网后访问某页面：
 *  - shellAvailable：外壳文档已缓存；
 *  - dataDeps：该页依赖中分类为 api 的资源（「内容」）；
 *  - renderable：外壳与全部数据依赖都在 → 路由能渲染内容；
 *    缺数据时详情路由挂起/白屏（正是验收事故）。图片缺失只影响媒体，不致白屏。
 */
export function offlineRenderReplay(pageId, cachedIds, manifest = SCENARIO_MANIFEST) {
  const page = manifest.pages.find((p) => p.id === pageId);
  if (!page) throw new RangeError(`未知页面: ${pageId}`);
  const have = cachedIds instanceof Set ? cachedIds : new Set(cachedIds);
  const resourceById = new Map(manifest.resources.map((r) => [r.id, r]));
  const deps = page.deps.map((id) => ({ id, resource: resourceById.get(id) || null }));
  const shellAvailable = have.has('r-shell');
  const dataDeps = deps.filter(({ resource }) => resource && (resource.url || '').includes('/api/'));
  const missingData = dataDeps.filter(({ id }) => !have.has(id)).map(({ id }) => id);
  const missingAssets = deps
    .filter(({ id, resource }) => resource && !String(resource.url).includes('/api/') && !have.has(id))
    .map(({ id }) => id);
  return {
    pageId,
    path: page.path,
    shellAvailable,
    renderable: shellAvailable && missingData.length === 0,
    missingData,
    missingAssets,
  };
}

// ---------------------------------------------------------------------------
// 总决策报告：一份清单 → 全部缓存决策（纯数据、可 JSON 序列化）
// ---------------------------------------------------------------------------

export function buildDecisionReport(manifest = SCENARIO_MANIFEST) {
  const scope = planCacheScope(manifest, { scope: 'core' });
  const coverage = evaluateCoverage(manifest.pages, new Set(scope.cachedIds));
  const publicCoverage = evaluateCoverage(manifest.pages, new Set(scope.publicCachedIds));

  const cutoff = retentionCutoffFromLastActive(
    OLD_CLIENT_LAST_ACTIVE_AGES_HOURS.map((h) => h * HOUR_MS), { quantile: 0.9 },
  );
  const versionSwitch = planVersionSwitch({
    existingCaches: EXISTING_CACHE_NAMES,
    prefix: SCENARIO_PREFIX,
    version: SCENARIO_VERSION,
    oldClients: OLD_CLIENTS,
    retentionCutoffMs: cutoff,
  });
  const logout = planLogoutCleanup(EXISTING_CACHE_NAMES, { ownerId: SCENARIO_OWNER });

  const entries = buildLruEntries(scope);
  const lru = lruEvictionPlan(entries, CAPACITY_CAP_BYTES);

  const update = runUpdateComparison();

  const incidentBefore = offlineRenderReplay('product-detail', LEGACY_SHELL_CACHED_IDS, manifest);
  const incidentAfter = offlineRenderReplay('product-detail', scope.cachedIds, manifest);
  const incidentAfterLogout = offlineRenderReplay('product-detail', scope.publicCachedIds, manifest);

  return {
    meta: {
      prefix: SCENARIO_PREFIX,
      version: SCENARIO_VERSION,
      ownerId: SCENARIO_OWNER,
      generatedBy: 'pwa/src/scenario.mjs',
      deterministic: true,
    },
    numbers: {
      totalPages: coverage.totalPages,
      readyPages: coverage.readyPages,
      coverageRatio: coverage.coverageRatio,
      coreTotal: coverage.coreTotal,
      coreReady: coverage.coreReady,
      coreCoverageRatio: coverage.coreCoverageRatio,
      retentionCutoffMs: cutoff,
      retentionQuantile: 0.9,
      dormantOldClients: versionSwitch.dormantCount,
      originQuotaBytes: ORIGIN_QUOTA_BYTES,
      capacityRatio: CAPACITY_RATIO,
      capacityCapBytes: CAPACITY_CAP_BYTES,
      cacheInitialBytes: lru.initialBytes,
      cacheFinalBytes: lru.finalBytes,
      lruEvictCount: lru.evictCount,
      updateImmediateDelayMs: update.runs.find((r) => r.mode === UPDATE_MODE.IMMEDIATE).activationDelayMs,
      updateImmediateInterruptions: update.runs.find((r) => r.mode === UPDATE_MODE.IMMEDIATE).interruptions,
      updateWaitDelayMs: update.runs.find((r) => r.mode === UPDATE_MODE.WAIT_TABS).activationDelayMs,
      updateWaitInterruptions: update.runs.find((r) => r.mode === UPDATE_MODE.WAIT_TABS).interruptions,
      chosenUpdateMode: update.chosen.mode,
    },
    scope: {
      targetPageIds: scope.targetPageIds,
      cachedIds: scope.cachedIds.slice().sort(),
      publicCachedIds: scope.publicCachedIds.slice().sort(),
      userCachedIds: scope.userCachedIds.slice().sort(),
      cachedBytes: scope.cachedBytes,
      decisions: scope.decisions,
    },
    coverage: {
      ratio: coverage.coverageRatio,
      coreRatio: coverage.coreCoverageRatio,
      rows: coverage.rows.map((r) => ({ pageId: r.pageId, core: r.core, ready: r.ready, missing: r.missing })),
      afterLogoutRatio: publicCoverage.coverageRatio,
      afterLogoutCoreRatio: publicCoverage.coreCoverageRatio,
      afterLogoutReadyPages: publicCoverage.readyPages,
    },
    versionSwitch,
    logout,
    capacity: {
      capBytes: lru.capBytes,
      initialBytes: lru.initialBytes,
      finalBytes: lru.finalBytes,
      overCap: lru.overCap,
      evictKeys: lru.evictKeys,
      evictedBytes: lru.evictedBytes,
      retainedCoreIds: scope.cachedIds.slice().sort(),
    },
    update: {
      runs: update.runs.map((r) => ({
        mode: r.mode,
        activationDelayMs: r.activationDelayMs,
        interruptions: r.interruptions,
        interruptedTabs: r.interruptedTabs,
        costMs: r.costMs,
      })),
      rankedModes: update.ranked.map((r) => r.mode),
      chosenMode: update.chosen.mode,
      rankedByCostModes: update.rankedByCost.map((r) => r.mode),
    },
    incident: {
      beforeFix: incidentBefore,
      afterScope: incidentAfter,
      afterLogout: incidentAfterLogout,
    },
  };
}

/** 只抽取「缓存决策」相关字段做签名（顺序稳定、无时间随机量）。 */
export function decisionSignature(report = buildDecisionReport()) {
  const payload = {
    numbers: report.numbers,
    scopeCached: report.scope.cachedIds,
    scopeUser: report.scope.userCachedIds,
    coverageRows: report.coverage.rows.map((r) => [r.pageId, r.ready, r.missing]),
    versionDelete: report.versionSwitch.deleteCaches,
    dormant: report.versionSwitch.dormantClients.map((c) => c.clientId),
    logoutDelete: report.logout.deleteCaches,
    lruEvict: report.capacity.evictKeys,
    updateRanked: report.update.rankedModes,
    incident: {
      before: [report.incident.beforeFix.renderable, report.incident.beforeFix.missingData],
      after: [report.incident.afterScope.renderable, report.incident.afterScope.missingData],
    },
  };
  return JSON.stringify(payload);
}

/** 同一清单重放两次：报告深相等且决策签名一致（题面确定性硬要求）。 */
export function runsAreDeterministic(manifest = SCENARIO_MANIFEST) {
  const a = buildDecisionReport(manifest);
  const b = buildDecisionReport(manifest);
  const sigA = decisionSignature(a);
  const sigB = decisionSignature(b);
  return {
    identical: JSON.stringify(a) === JSON.stringify(b),
    signatureEqual: sigA === sigB,
    signature: sigA,
    signatureLength: sigA.length,
  };
}

// 模块加载即跑一次校准：导出的数字常量就是公式在固定清单上的输出。
export const DECISION_REPORT = buildDecisionReport();
export const COVERAGE_RATIO = DECISION_REPORT.numbers.coverageRatio;
export const CORE_COVERAGE_RATIO = DECISION_REPORT.numbers.coreCoverageRatio;
