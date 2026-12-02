
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import {
  UPDATE_MODE,
  CACHE_STORE,
  capacityCapBytes,
  percentileNearestRank,
  retentionCutoffFromLastActive,
  versionOfCacheName,
  staleVersionCaches,
  cachesForOwner,
  planLogoutCleanup,
  planVersionSwitch,
  evaluateCoverage,
  planCacheScope,
  lruEvictionPlan,
  createCacheStore,
  routeRequest,
  classifyResource,
  isUserScopedResource,
  cacheAllowsStorage,
  userCacheName,
  rankUpdateStrategies,
  resourceKey,
} from '../src/pwa.mjs';
import {
  SCENARIO_MANIFEST,
  SCENARIO_PAGES,
  SCENARIO_RESOURCES,
  SCENARIO_PREFIX,
  SCENARIO_VERSION,
  SCENARIO_OWNER,
  ORIGIN_QUOTA_BYTES,
  CAPACITY_RATIO,
  CAPACITY_CAP_BYTES,
  RETENTION_CUTOFF_MS,
  OLD_CLIENT_LAST_ACTIVE_AGES_HOURS,
  OLD_CLIENTS,
  EXISTING_CACHE_NAMES,
  LEGACY_SHELL_CACHED_IDS,
  PREFETCH_IMAGE_COUNT,
  PREFETCH_IMAGE_BYTES,
  TAB_SESSIONS,
  buildDecisionReport,
  decisionSignature,
  runsAreDeterministic,
  simulateUpdateMode,
  runUpdateComparison,
  offlineRenderReplay,
  buildLruEntries,
} from '../src/scenario.mjs';

const benchPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../bench/cache-decision.mjs');
const KiB = 1024;
const MiB = 1024 * KiB;
const HOUR = 3600 * 1000;

const expectedEvictKeys = Array.from({ length: 19 }, (_, i) => `pf-img-${String(i + 1).padStart(3, '0')}`);

// ---------------------------------------------------------------------------
// 数字 1：缓存范围 = 离线可用页面数 / 总页面数（核心路径全覆盖）
// ---------------------------------------------------------------------------

test('数字 1：缓存范围 = 8/10 = 0.8，且 8 个核心页面 100% 覆盖', () => {
  const r = buildDecisionReport();
  assert.equal(r.numbers.totalPages, 10);
  assert.equal(r.numbers.readyPages, 8);
  assert.equal(r.numbers.coverageRatio, 0.8);
  assert.equal(r.numbers.coreTotal, 8);
  assert.equal(r.numbers.coreReady, 8);
  assert.equal(r.numbers.coreCoverageRatio, 1);
  // ±20% 容差带 [0.64, 0.96]
  assert.ok(COVERAGE_IN_BAND(r.numbers.coverageRatio, 0.8));
  // 事故页（商品详情）在新范围下离线可用；两个非核心页不在保证范围
  const detail = r.coverage.rows.find((x) => x.pageId === 'product-detail');
  assert.equal(detail.ready, true);
  assert.deepEqual(detail.missing, []);
  assert.equal(r.coverage.rows.find((x) => x.pageId === 'help').ready, false);
  assert.equal(r.coverage.rows.find((x) => x.pageId === 'about').ready, false);
});

function COVERAGE_IN_BAND(v, ref) {
  return v >= ref * 0.8 && v <= ref * 1.2;
}

test('evaluateCoverage 是纯比值：空页面/全就绪/部分缺失', () => {
  assert.deepEqual(evaluateCoverage([], []), {
    totalPages: 0, readyPages: 0, coverageRatio: 0, coreTotal: 0, coreReady: 0, coreCoverageRatio: 0, rows: [],
  });
  const pages = [
    { id: 'a', core: true, deps: ['x'] },
    { id: 'b', core: false, deps: ['y'] },
  ];
  const all = evaluateCoverage(pages, ['x', 'y']);
  assert.equal(all.coverageRatio, 1);
  assert.equal(all.coreCoverageRatio, 1);
  const none = evaluateCoverage(pages, []);
  assert.equal(none.coverageRatio, 0);
  assert.equal(none.coreCoverageRatio, 0);
  const half = evaluateCoverage(pages, ['x']);
  assert.equal(half.coverageRatio, 0.5);
  assert.equal(half.coreCoverageRatio, 1);
  assert.deepEqual(half.rows[1].missing, ['y']);
});

test('planCacheScope(core)：核心依赖全部入缓存，隐私接口进 user 池，no-store/POST/范围外被排除', () => {
  const scope = planCacheScope(SCENARIO_MANIFEST, { scope: 'core' });
  // 30 个核心依赖资源被决策缓存（含 6 个带 owner 的用户接口）
  assert.equal(scope.cachedIds.length, 30);
  assert.equal(scope.userCachedIds.length, 6);
  assert.deepEqual(scope.userCachedIds.slice().sort(), [
    'api-addresses', 'api-cart', 'api-checkout-quote', 'api-me', 'api-order-9001', 'api-orders',
  ]);
  // 事故详情页的两条接口数据都在缓存范围
  for (const id of ['api-product', 'api-reviews', 'p1-hero', 'p1-g2', 'p1-g3', 'p1-g4', 'r-shell']) {
    assert.ok(scope.cachedIds.includes(id), `${id} 必须在核心缓存范围`);
  }
  const risk = scope.decisions.find((d) => d.id === 'api-risk-challenge');
  assert.equal(risk.cache, false);
  assert.equal(risk.store, CACHE_STORE.NONE);
  assert.ok(['outside-scope', 'no-store-not-cached'].includes(risk.reason));
  const create = scope.decisions.find((d) => d.id === 'api-order-create');
  assert.equal(create.cache, false);
  assert.equal(create.strategy, 'network-only');
  const help = scope.decisions.find((d) => d.id === 'help-doc');
  assert.equal(help.cache, false);
  assert.equal(help.reason, 'outside-scope');
  // scope=all 时帮助/关于文档也纳入
  const all = planCacheScope(SCENARIO_MANIFEST, { scope: 'all' });
  assert.ok(all.cachedIds.includes('help-doc') && all.cachedIds.includes('about-doc'));
});

test('planCacheScope：核心依赖里的 no-store / POST 即使在范围内也不入库', () => {
  const manifest = {
    pages: [{ id: 'p', core: true, deps: ['a', 'b', 'c'] }],
    resources: [
      { id: 'a', method: 'GET', url: 'https://app.test/assets/a.js', bytes: 10 },
      { id: 'b', method: 'GET', url: 'https://app.test/api/v1/x', cacheControl: 'no-store', bytes: 5 },
      { id: 'c', method: 'POST', url: 'https://app.test/api/v1/y' },
    ],
  };
  const s = planCacheScope(manifest);
  assert.deepEqual(s.cachedIds, ['a']);
  assert.equal(s.decisions.find((d) => d.id === 'b').reason, 'no-store-not-cached');
  assert.equal(s.decisions.find((d) => d.id === 'c').reason, 'write-method-not-cached');
});

test('classifyResource 与既有 pickStrategy 同口径，并补出隐私/存储池', () => {
  assert.equal(classifyResource({ method: 'GET', type: 'navigate', url: '/products/p-1' }).kind, 'navigate');
  assert.equal(classifyResource({ method: 'GET', type: 'navigate', url: '/products/p-1' }).store, CACHE_STORE.VERSION);
  const stat = classifyResource({ method: 'GET', type: 'xhr', url: 'https://cdn.test/assets/app.a1.js' });
  assert.equal(stat.strategy, 'cache-first');
  assert.equal(stat.kind, 'static');
  assert.equal(stat.store, CACHE_STORE.VERSION);
  const pubApi = classifyResource({ method: 'GET', type: 'xhr', url: 'https://app.test/api/v1/products/p-1' });
  assert.equal(pubApi.strategy, 'network-first');
  assert.equal(pubApi.kind, 'api');
  assert.equal(pubApi.userScoped, false);
  assert.equal(pubApi.store, CACHE_STORE.VERSION);
  const userApi = classifyResource({ method: 'GET', type: 'xhr', url: 'https://app.test/api/v1/orders', ownerId: 'u-88' });
  assert.equal(userApi.userScoped, true);
  assert.equal(userApi.store, CACHE_STORE.USER);
  const post = classifyResource({ method: 'POST', url: '/api/orders' });
  assert.equal(post.strategy, 'network-only');
  assert.equal(post.cacheable, false);
  assert.equal(classifyResource({ method: 'GET', url: '/other' }).kind, 'other');
});

test('隐私识别：显式标记 / ownerId / 用户域路径；no-store 门', () => {
  assert.equal(isUserScopedResource({ url: '/api/v1/account/me' }), true);
  assert.equal(isUserScopedResource({ url: '/api/v1/orders/o-1' }), true);
  assert.equal(isUserScopedResource({ url: '/api/v1/cart/summary' }), true);
  assert.equal(isUserScopedResource({ url: '/api/v1/products/p-1' }), false);
  assert.equal(isUserScopedResource({ url: 'https://app.test/api/checkout/quote' }), true);
  assert.equal(isUserScopedResource({ userScoped: true, url: '/assets/x.js' }), true);
  assert.equal(isUserScopedResource({ ownerId: 'u-1', url: '/assets/x.js' }), true);
  assert.equal(cacheAllowsStorage('no-store'), false);
  assert.equal(cacheAllowsStorage('public, max-age=60'), true);
  assert.equal(cacheAllowsStorage('no-cache'), true); // no-cache 可存，用前回源校验
  assert.equal(cacheAllowsStorage(null), true);
  assert.equal(resourceKey({ method: 'get', url: 'https://a.test/x#frag' }), 'GET https://a.test/x');
});

// ---------------------------------------------------------------------------
// 数字 2：版本切换时机 = 老版本客户端最后活跃时长 p90 = 7 天
// ---------------------------------------------------------------------------

test('数字 2：保留截止线 = p90(最后活跃样本) = 168h = 604800000ms（7 天）', () => {
  assert.deepEqual(OLD_CLIENT_LAST_ACTIVE_AGES_HOURS,
    [1, 2, 3, 4, 5, 6, 8, 10, 12, 18, 24, 30, 36, 48, 60, 72, 96, 168, 336, 720]);
  assert.equal(RETENTION_CUTOFF_MS, 168 * HOUR);
  assert.equal(RETENTION_CUTOFF_MS, 604_800_000);
  assert.equal(retentionCutoffFromLastActive(OLD_CLIENTS.map((c) => c.lastActiveAgoMs)), RETENTION_CUTOFF_MS);
  // ±20% 容差带 [5.6d, 8.4d]
  assert.ok(RETENTION_CUTOFF_MS >= 7 * 24 * 3600 * 1000 * 0.8);
  assert.ok(RETENTION_CUTOFF_MS <= 7 * 24 * 3600 * 1000 * 1.2);
});

test('percentileNearestRank 边界与校验', () => {
  assert.equal(percentileNearestRank([1, 2, 3, 4], 0.5), 2); // ceil(2)
  assert.equal(percentileNearestRank([1, 2, 3, 4], 0.9), 4);  // ceil(3.6)=4
  assert.equal(percentileNearestRank([720, 1, 168], 1), 720); // 内部排序
  assert.throws(() => percentileNearestRank([], 0.9), RangeError);
  assert.throws(() => percentileNearestRank([1, 2], 0), RangeError);
  assert.throws(() => percentileNearestRank([1, 2], 1.2), RangeError);
});

test('版本缓存名解析：识别带 -user- 后缀的同前缀旧版本', () => {
  assert.equal(versionOfCacheName('shop-cache-v5', SCENARIO_PREFIX), 5);
  assert.equal(versionOfCacheName('shop-cache-v4-user-u-88', SCENARIO_PREFIX), 4);
  assert.equal(versionOfCacheName('other-app-v1', SCENARIO_PREFIX), null);
  assert.equal(userCacheName(SCENARIO_PREFIX, SCENARIO_VERSION, SCENARIO_OWNER),
    'shop-cache-v5-user-u-88');
  const stale = staleVersionCaches(EXISTING_CACHE_NAMES, { prefix: SCENARIO_PREFIX, version: SCENARIO_VERSION });
  assert.deepEqual(stale.sort(), [
    'shop-cache-v1',
    'shop-cache-v2',
    'shop-cache-v4',
    'shop-cache-v4-user-u-88',
  ]);
});

test('planVersionSwitch：激活即删全部旧版本缓存；超截止线的老客户端标记 dormant', () => {
  const plan = planVersionSwitch({
    existingCaches: EXISTING_CACHE_NAMES,
    prefix: SCENARIO_PREFIX,
    version: SCENARIO_VERSION,
    oldClients: OLD_CLIENTS,
    retentionCutoffMs: RETENTION_CUTOFF_MS,
  });
  assert.equal(plan.currentCache, 'shop-cache-v5');
  assert.deepEqual(plan.deleteCaches, [
    'shop-cache-v1',
    'shop-cache-v2',
    'shop-cache-v4',
    'shop-cache-v4-user-u-88',
  ]);
  assert.equal(plan.deleteCount, 4);
  assert.equal(plan.dormantCount, 2);
  assert.deepEqual(plan.dormantClients.map((c) => c.clientId), ['old-client-19', 'old-client-20']);
  // 严格超过截止线才算长期不打开（恰好 168h 的 old-client-18 不算）
  assert.ok(!plan.dormantClients.some((c) => c.clientId === 'old-client-18'));
});

test('登出清理：删掉该用户跨版本的全部隔离缓存，公共版本缓存不动', () => {
  const logout = planLogoutCleanup(EXISTING_CACHE_NAMES, { ownerId: SCENARIO_OWNER });
  assert.deepEqual(logout.deleteCaches, [
    'shop-cache-v4-user-u-88',
    'shop-cache-v5-user-u-88',
  ]);
  assert.equal(logout.deleteCount, 2);
  assert.deepEqual(cachesForOwner(EXISTING_CACHE_NAMES, 'u-99'), []);
  // 报告里的登出计划与之一致
  const r = buildDecisionReport();
  assert.deepEqual(r.logout.deleteCaches, logout.deleteCaches);
});

// ---------------------------------------------------------------------------
// 数字 3：容量上限 = 站点配额 × 比例；超限 LRU
// ---------------------------------------------------------------------------

test('数字 3：容量上限 = 256MiB × 0.5 = 128MiB = 134217728 字节', () => {
  assert.equal(ORIGIN_QUOTA_BYTES, 256 * MiB);
  assert.equal(CAPACITY_RATIO, 0.5);
  assert.equal(CAPACITY_CAP_BYTES, 128 * MiB);
  assert.equal(CAPACITY_CAP_BYTES, 134_217_728);
  assert.equal(capacityCapBytes(ORIGIN_QUOTA_BYTES, CAPACITY_RATIO), CAPACITY_CAP_BYTES);
  // 默认比例也是 0.5
  assert.equal(capacityCapBytes(1000), 500);
  assert.throws(() => capacityCapBytes(0), RangeError);
  assert.throws(() => capacityCapBytes(-1), RangeError);
  assert.throws(() => capacityCapBytes(1000, 0), RangeError);
  assert.throws(() => capacityCapBytes(1000, 1.5), RangeError);
  // ±20% 容差带
  assert.ok(CAPACITY_CAP_BYTES >= 128 * MiB * 0.8 && CAPACITY_CAP_BYTES <= 128 * MiB * 1.2);
});

test('LRU 回放：80 张 2MiB 预取图 + 核心条目 → 淘汰最旧 19 张 pf-img-001..019', () => {
  const r = buildDecisionReport();
  const lru = r.capacity;
  assert.equal(lru.initialBytes, 173_699_664);
  assert.equal(lru.evictKeys.length, 19);
  assert.deepEqual(lru.evictKeys, expectedEvictKeys);
  assert.equal(lru.finalBytes, 133_853_776);
  assert.ok(lru.finalBytes <= lru.capBytes, '淘汰后必须回到上限以内');
  assert.ok(lru.initialBytes > lru.capBytes, '初始确实超上限');
  // 核心范围条目一个都不被淘汰（它们的 lastUsedAt 都晚于预取突发）
  for (const id of ['r-shell', 'r-js', 'api-product', 'api-reviews', 'p1-hero', 'api-orders', 'api-me']) {
    assert.ok(!lru.evictKeys.includes(id), `核心条目 ${id} 不应被 LRU 淘汰`);
    assert.ok(lru.retainedCoreIds.includes(id));
  }
  // 被淘汰的全是无界预取图
  assert.ok(lru.evictKeys.every((k) => k.startsWith('pf-img-')));
});

test('lruEvictionPlan 纯函数：同刻按 key 全序、超大门条目也能淘汰、两次结果一致', () => {
  const entries = [
    { key: 'b', bytes: 10, lastUsedAt: 5 },
    { key: 'a', bytes: 10, lastUsedAt: 5 }, // 同 lastUsedAt → key 升序先淘汰 a
    { key: 'c', bytes: 100, lastUsedAt: 1 }, // 最久未用且超大
  ];
  const plan1 = lruEvictionPlan(entries, 15);
  assert.deepEqual(plan1.evictKeys, ['c', 'a']); // c(t=1,100B) 先；仍超 cap → t=5 中 a< b 淘汰 a
  assert.ok(plan1.finalBytes <= 15);
  const plan2 = lruEvictionPlan(entries.map((e) => ({ ...e })), 15);
  assert.deepEqual(plan2.evictKeys, plan1.evictKeys);
  // 单个条目超过上限：淘汰它后归零
  const big = lruEvictionPlan([{ key: 'huge', bytes: 1000, lastUsedAt: 0 }], 100);
  assert.deepEqual(big.evictKeys, ['huge']);
  assert.equal(big.finalBytes, 0);
  assert.throws(() => lruEvictionPlan([], -1), RangeError);
  // 不超限时不淘汰
  const ok = lruEvictionPlan([{ key: 'a', bytes: 1, lastUsedAt: 0 }], 10);
  assert.deepEqual(ok.evictKeys, []);
  assert.deepEqual(ok.retainedKeys, ['a']);
});

test('容量回放条目形状：80 预取 + 30 核心 = 110 条，预取每条 2MiB', () => {
  const scope = planCacheScope(SCENARIO_MANIFEST, { scope: 'core' });
  const entries = buildLruEntries(scope);
  assert.equal(entries.length, PREFETCH_IMAGE_COUNT + scope.cachedIds.length);
  assert.equal(PREFETCH_IMAGE_BYTES, 2 * MiB);
  assert.equal(PREFETCH_IMAGE_COUNT, 80);
  const pf = entries.filter((e) => e.key.startsWith('pf-img-'));
  assert.equal(pf.length, 80);
  assert.ok(pf.every((e) => e.bytes === 2 * MiB));
});

// ---------------------------------------------------------------------------
// 两种更新方式对照：更新延迟 + 打断次数
// ---------------------------------------------------------------------------

test('immediate：2s 激活，2 个进行中关键任务被打断（结算表单 + 草稿）', () => {
  const m = simulateUpdateMode(UPDATE_MODE.IMMEDIATE);
  assert.equal(m.activatedAt, 2000);
  assert.equal(m.activationDelayMs, 2000);
  assert.equal(m.interruptions, 2);
  assert.deepEqual(m.interruptedTabs.map((t) => t.tabId).sort(), ['tab-checkout', 'tab-draft']);
  assert.deepEqual(m.interruptedTabs.map((t) => t.taskKind).sort(), ['checkout-form', 'draft-editor']);
});

test('wait-tabs：等最后一个标签（4 天仪表盘）关闭 → 延迟 96h，打断 0', () => {
  const m = simulateUpdateMode(UPDATE_MODE.WAIT_TABS);
  assert.equal(m.activatedAt, 96 * HOUR);
  assert.equal(m.activationDelayMs, 345_600_000);
  assert.equal(m.interruptions, 0);
  assert.deepEqual(m.interruptedTabs, []);
});

test('runUpdateComparison：按 (打断次数, 延迟) 排序选中 wait-tabs', () => {
  const cmp = runUpdateComparison();
  assert.deepEqual(cmp.ranked.map((r) => r.mode), ['wait-tabs', 'immediate']);
  assert.equal(cmp.chosen.mode, UPDATE_MODE.WAIT_TABS);
  const imm = cmp.runs.find((r) => r.mode === 'immediate');
  const wait = cmp.runs.find((r) => r.mode === 'wait-tabs');
  assert.equal(imm.activationDelayMs, 2000);
  assert.equal(imm.interruptions, 2);
  assert.equal(wait.activationDelayMs, 345_600_000);
  assert.equal(wait.interruptions, 0);
  // 加权代价敏感性口径下 immediate 更便宜（报告中如实对照，主选择仍是安全序）
  assert.deepEqual(cmp.rankedByCost.map((r) => r.mode), ['immediate', 'wait-tabs']);
});

test('rankUpdateStrategies 排序规则：打断优先、延迟次之、mode 字典序兜底', () => {
  const r = rankUpdateStrategies([
    { mode: 'immediate', activationDelayMs: 100, interruptions: 1 },
    { mode: 'wait-tabs', activationDelayMs: 999, interruptions: 0 },
  ]);
  assert.equal(r.chosen.mode, 'wait-tabs');
  const tie = rankUpdateStrategies([
    { mode: 'b-mode', activationDelayMs: 10, interruptions: 0 },
    { mode: 'a-mode', activationDelayMs: 10, interruptions: 0 },
  ]);
  assert.deepEqual(tie.ranked.map((x) => x.mode), ['a-mode', 'b-mode']);
});

test('不变量：温和策略的最坏标签驻留 96h 不超过版本保留截止线 7d', () => {
  const maxClose = Math.max(...TAB_SESSIONS.map((t) => t.closedAt));
  assert.equal(maxClose, 96 * HOUR);
  assert.ok(maxClose <= RETENTION_CUTOFF_MS, '等待标签关闭的延迟必须在旧缓存保留窗口内');
});

// ---------------------------------------------------------------------------
// 事故复现 + 确定性（同一份清单重放两次同样的缓存决策）
// ---------------------------------------------------------------------------

test('事故复现：旧策略（仅外壳+静态）下详情页不可渲染，缺 api-product/api-reviews', () => {
  const before = offlineRenderReplay('product-detail', LEGACY_SHELL_CACHED_IDS);
  assert.equal(before.shellAvailable, true); // 外壳在 → 首页/路由能开
  assert.equal(before.renderable, false);    // 数据没了 → 详情白屏
  assert.deepEqual(before.missingData, ['api-product', 'api-reviews']);
  assert.deepEqual(before.missingAssets, ['p1-hero', 'p1-g2', 'p1-g3', 'p1-g4']);
  const after = offlineRenderReplay('product-detail', buildDecisionReport().scope.cachedIds);
  assert.equal(after.renderable, true);
  assert.deepEqual(after.missingData, []);
  assert.deepEqual(after.missingAssets, []);
});

test('登出后公共详情页仍离线可用（隐私清理只删用户池，不伤公共缓存）', () => {
  const r = buildDecisionReport();
  const afterLogout = offlineRenderReplay('product-detail', r.scope.publicCachedIds);
  assert.equal(afterLogout.renderable, true);
  // 但用户核心页在登出后不再具备离线数据
  const coverage = evaluateCoverage(SCENARIO_PAGES, new Set(r.scope.publicCachedIds));
  assert.equal(coverage.coverageRatio, 0.4);   // 只剩 home/category/search/product-detail
  assert.equal(coverage.coreCoverageRatio, 0.5);
  assert.equal(r.coverage.afterLogoutRatio, 0.4);
});

test('确定性：同一清单两次报告深相等、决策签名一致', () => {
  const d = runsAreDeterministic();
  assert.equal(d.identical, true);
  assert.equal(d.signatureEqual, true);
  assert.ok(d.signature.startsWith('{"numbers"'));
  const r1 = buildDecisionReport();
  const r2 = buildDecisionReport();
  assert.equal(JSON.stringify(r1), JSON.stringify(r2));
  assert.equal(decisionSignature(r1), decisionSignature(r2));
});

test('确定性：结构相同的清单副本（深拷贝）给出同样的缓存决策', () => {
  const clone = JSON.parse(JSON.stringify(SCENARIO_MANIFEST));
  const a = buildDecisionReport(SCENARIO_MANIFEST);
  const b = buildDecisionReport(clone);
  assert.deepEqual(b.numbers, a.numbers);
  assert.deepEqual(b.capacity.evictKeys, a.capacity.evictKeys);
  assert.deepEqual(b.versionSwitch.deleteCaches, a.versionSwitch.deleteCaches);
  assert.equal(decisionSignature(b), decisionSignature(a));
});

test('清单形状自检：10 页 / 8 核心 / 34 资源 / 20 老客户端 / 5 标签会话', () => {
  assert.equal(SCENARIO_PAGES.length, 10);
  assert.equal(SCENARIO_PAGES.filter((p) => p.core).length, 8);
  assert.equal(SCENARIO_RESOURCES.length, 34);
  assert.equal(OLD_CLIENTS.length, 20);
  assert.equal(TAB_SESSIONS.length, 5);
  // 每个页面的 deps 都能在资源清单里找到
  const ids = new Set(SCENARIO_RESOURCES.map((r) => r.id));
  for (const p of SCENARIO_PAGES) for (const d of p.deps) assert.ok(ids.has(d), `${p.id} 依赖未知资源 ${d}`);
});

// ---------------------------------------------------------------------------
// 策略路由器：三类策略 + 离线回退的可执行验证（mock Cache/fetch）
// ---------------------------------------------------------------------------

function mockResponse(over = {}) {
  return { ok: true, status: 200, body: 'payload', bytes: 7, cacheControl: null, ...over };
}

test('路由器：静态资源 cache-first——命中缓存时不再发网络请求', async () => {
  const store = createCacheStore({ now: () => 1000 });
  const req = { method: 'GET', type: 'xhr', url: 'https://cdn.shop.test/assets/app.a1.js' };
  let calls = 0;
  const fetchMock = async () => { calls += 1; return mockResponse({ body: 'JS', bytes: 2 }); };
  const first = await routeRequest(req, { cache: store, fetch: fetchMock });
  assert.equal(first.source, 'network');
  assert.equal(calls, 1);
  assert.equal(await store.has(resourceKey(req)), true);
  const second = await routeRequest(req, { cache: store, fetch: async () => { throw new Error('should not call'); } });
  assert.equal(second.source, 'cache');
  assert.equal(second.response.body, 'JS');
  assert.equal(calls, 1); // 第二次完全没走网络
});

test('路由器：接口 network-first——在线成功入库；断网回退缓存并标记 offline', async () => {
  const store = createCacheStore({ now: () => 0 });
  const req = { method: 'GET', type: 'xhr', url: 'https://app.shop.test/api/v1/products/p-1001' };
  const online = await routeRequest(req, { cache: store, fetch: async () => mockResponse({ body: { id: 'p-1001' }, bytes: 10 }) });
  assert.equal(online.source, 'network');
  const offline = await routeRequest(req, { cache: store, fetch: async () => { throw new Error('network down'); } });
  assert.equal(offline.source, 'cache');
  assert.equal(offline.offline, true);
  assert.deepEqual(offline.response.body, { id: 'p-1001' });
  // 无缓存且断网 → none（由上层 fallback/offlinePage 兜底）
  const empty = createCacheStore();
  const none = await routeRequest(req, { cache: empty, fetch: async () => { throw new Error('down'); } });
  assert.equal(none.source, 'none');
  assert.equal(none.response, null);
});

test('路由器：导航 network-first——断网用缓存外壳；无缓存用 offlinePage；都没有 none', async () => {
  const store = createCacheStore();
  const nav = { method: 'GET', type: 'navigate', url: 'https://app.shop.test/' };
  await store.put(resourceKey(nav), { body: '<html>shell</html>' }, { bytes: 12 });
  const hit = await routeRequest(nav, { cache: store, fetch: async () => { throw new Error('down'); } });
  assert.equal(hit.source, 'cache');
  assert.equal(hit.response.body, '<html>shell</html>');
  const offlinePage = { body: '<html>offline</html>' };
  const viaPage = await routeRequest(nav, { cache: createCacheStore(), fetch: async () => { throw new Error('down'); }, offlinePage });
  assert.equal(viaPage.source, 'offline');
  assert.equal(viaPage.response.body, '<html>offline</html>');
  const none = await routeRequest(nav, { cache: createCacheStore(), fetch: async () => { throw new Error('down'); } });
  assert.equal(none.source, 'none');
});

test('路由器：POST network-only 且绝不写缓存；用户接口入库带 owner/store 标记', async () => {
  const store = createCacheStore();
  const post = { method: 'POST', url: 'https://app.shop.test/api/v1/orders' };
  const res = await routeRequest(post, { cache: store, fetch: async () => mockResponse({ body: { ok: true } }) });
  assert.equal(res.source, 'network');
  assert.equal(store.keys().length, 0);
  const userReq = { method: 'GET', type: 'xhr', url: 'https://app.shop.test/api/v1/orders', ownerId: 'u-88' };
  await routeRequest(userReq, { cache: store, fetch: async () => mockResponse({ body: [1, 2] }) });
  const entries = store.entries();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].ownerId, 'u-88');
  assert.equal(entries[0].store, CACHE_STORE.USER);
});

test('路由器：SWR 有缓存直接返回缓存；createCacheStore.match 触达 LRU 时间', async () => {
  const clock = { t: 100 };
  const store = createCacheStore({ now: () => clock.t });
  const req = { method: 'GET', type: 'xhr', url: 'https://app.shop.test/other/page' };
  await store.put(resourceKey(req), { body: 'swr' }, { bytes: 3 });
  clock.t = 200;
  const out = await routeRequest(req, { cache: store, fetch: async () => { throw new Error('不得调用'); } });
  assert.equal(out.source, 'cache');
  assert.equal(store.entries()[0].lastUsedAt, 200);
  assert.equal(store.sizeBytes(), 3);
});

// ---------------------------------------------------------------------------
// 可复现报告脚本（bench）子进程退出码必须为 0
// ---------------------------------------------------------------------------

test('bench/cache-decision.mjs 可独立运行：打印三个数字并通过全部断言', () => {
  const out = execFileSync(process.execPath, [benchPath], { encoding: 'utf8' });
  assert.match(out, /缓存范围.*0\.8/);
  assert.match(out, /版本切换时机.*604800000/);
  assert.match(out, /容量上限.*134217728/);
  assert.match(out, /pf-img-019/);
  assert.match(out, /wait-tabs/);
  assert.match(out, /全部断言通过/);
});
