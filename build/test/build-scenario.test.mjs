import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  optimalChunkBytes,
  deriveGranularity,
  granularityCost,
  splitChunks,
  planChunks,
  buildReferencePlan,
  REFERENCE_MODULES,
  REFERENCE_OPTIONS,
  NETWORK_PROFILES,
  SHARED_POLICY,
  FIRST_SCREEN_BUDGET_BYTES,
  formatBytes,
} from '../src/build.mjs';

const cloneModules = () => REFERENCE_MODULES.map((m) => ({ ...m, deps: [...(m.deps ?? [])], dynamicDeps: [...(m.dynamicDeps ?? [])] }));
const cloneOptions = () => ({ ...REFERENCE_OPTIONS, routes: Object.fromEntries(Object.entries(REFERENCE_ROUTES()).map(([r, s]) => [r, [...s]])) });
function REFERENCE_ROUTES() {
  // 与 build.mjs 中 REFERENCE_ROUTES 同构的本地副本（通过 options 显式传入）
  return {
    home: ['home-page', 'home-banner', 'feed-list'],
    dashboard: ['dashboard-page', 'chart-wrap'],
    analytics: ['analytics-page'],
    reports: ['reports-page', 'report-table'],
    settings: ['settings-page'],
    profile: ['profile-page', 'avatar-upload'],
    login: ['login-page'],
    search: ['search-page', 'search-index'],
  };
}

test('最优粒度 g* = 带宽 × 单次握手耗时（默认剖面 10Mbps/100ms = 125KB）', () => {
  assert.equal(optimalChunkBytes({ bandwidthBps: 10_000_000, handshakeMs: 100 }), 125_000);
  assert.equal(optimalChunkBytes('typical-h2'), 125_000);
  assert.equal(optimalChunkBytes(NETWORK_PROFILES['slow-4g']), 30_000);
  assert.equal(optimalChunkBytes('fast-h2'), 125_000);
  assert.equal(optimalChunkBytes('h1-cold'), 375_000);
  assert.equal(formatBytes(125_000), '125 KB');
  assert.equal(formatBytes(6_540_000), '6.54 MB');
});

test('粒度等式在相等点成立：单块传输时间 = 握手耗时', () => {
  const M = 1_250_000; // 10 块 × 125KB
  const at = granularityCost({ totalBytes: M, chunkBytes: 125_000, network: 'typical-h2' });
  assert.equal(at.requests, 10);
  assert.equal(at.handshakeTotalMs, 1000); // N × t
  assert.equal(at.transferTotalMs, 1000); // M / B
  assert.equal(at.balanceRatio, 1);
  // 块切得过细：握手总开销占主导
  const fine = granularityCost({ totalBytes: M, chunkBytes: 10_000, network: 'typical-h2' });
  assert.equal(fine.requests, 125);
  assert.ok(fine.handshakeTotalMs > fine.transferTotalMs * 5);
  // 粒度配置：target= g*，max=2g*
  const g = deriveGranularity('typical-h2');
  assert.equal(g.targetBytes, 125_000);
  assert.equal(g.maxBytes, 250_000);
  assert.equal(g.minBytes, 31_250);
});

test('网络参数非法或剖面名未知时抛错', () => {
  assert.throws(() => optimalChunkBytes({ bandwidthBps: 0, handshakeMs: 100 }), RangeError);
  assert.throws(() => optimalChunkBytes({ bandwidthBps: 1e6, handshakeMs: -1 }), RangeError);
  assert.throws(() => optimalChunkBytes('no-such-profile'), RangeError);
});

test('同样的依赖图构建两次，分块结果 deepEqual（且与输入顺序无关）', () => {
  const p1 = buildReferencePlan();
  const p2 = buildReferencePlan();
  assert.deepEqual(p2, p1);
  const shuffled = cloneModules().reverse();
  const p3 = planChunks(shuffled, cloneOptions());
  assert.deepEqual(p3, p1);
  // splitChunks 原语同样确定
  const entries = cloneModules().map((m) => ({ name: m.name, deps: m.deps ?? [], size: m.size }));
  assert.deepEqual(splitChunks(entries), splitChunks(entries));
  // 结果可 JSON 序列化（纯数据）
  assert.doesNotThrow(() => JSON.stringify(p1));
});

test('参考计划三个关键数：粒度 125KB、首屏上界 700KB 内实测 654KB/4 请求、整包 16 块', () => {
  const p = buildReferencePlan();
  assert.equal(p.granularity.targetBytes, 125_000);
  assert.equal(p.granularity.maxBytes, 250_000);
  assert.equal(p.policy.minRoutes, SHARED_POLICY.minRoutes);
  assert.equal(p.policy.minBytes, SHARED_POLICY.minBytes);
  assert.equal(p.budgetBytes, FIRST_SCREEN_BUDGET_BYTES);
  assert.equal(p.firstScreen.chunkCount, 4);
  assert.deepEqual(p.firstScreen.chunkIds, ['main-1', 'main-2', 'main-3', 'route-home-1']);
  assert.equal(p.firstScreen.bytes, 654_000);
  assert.ok(p.firstScreen.gzip > 0 && p.firstScreen.gzip < p.firstScreen.bytes);
  assert.equal(p.firstScreen.ok, true);
  assert.ok(p.firstScreen.bytes <= FIRST_SCREEN_BUDGET_BYTES);
  assert.equal(p.totals.chunkCount, 16); // 请求数从 1 涨到“十几”
  assert.equal(p.totals.moduleCount, 32);
});

test('首屏不含三个图表库：1.35MB 图表代码全部落在懒加载路由块', () => {
  const p = buildReferencePlan();
  const firstNames = new Set(p.chunks.filter((c) => p.firstScreen.chunkIds.includes(c.id)).flatMap((c) => c.names));
  for (const lib of ['chart-echarts', 'chart-d3', 'chart-chartjs']) {
    assert.ok(!firstNames.has(lib), `${lib} 不应出现在首屏`);
  }
  const libChunks = p.chunks.filter((c) => c.names.some((n) => ['chart-echarts', 'chart-d3', 'chart-chartjs'].includes(n)));
  assert.ok(libChunks.every((c) => c.kind === 'route' && c.route !== 'home'));
  // 旧主包口径：三库合计 1350KB，占原图 3041KB 的 44%
  const threeLibs = 900_000 + 260_000 + 190_000;
  assert.equal(threeLibs, 1_350_000);
});

test('公共依赖策略：图表域共享模块聚成亲和 shared 块、运行时单例、不进首屏', () => {
  const p = buildReferencePlan();
  const byId = new Map(p.chunks.map((c) => [c.id, c]));
  const lazy1 = byId.get('shared-lazy-1');
  const lazy2 = byId.get('shared-lazy-2');
  assert.deepEqual(lazy1.names, ['chart-core', 'realtime']); // 同属 dashboard/analytics 图表域
  assert.deepEqual(lazy2.names, ['form-kit']);               // 表单域不与图表域混块
  assert.equal(lazy1.kind, 'shared');
  assert.equal(lazy1.phase, 'lazy');
  assert.ok(!p.firstScreen.chunkIds.includes('shared-lazy-1'));
  // 被多处动态引用的 realtime 只有一份拷贝，且块大小受上限约束
  const rtOccurrences = p.chunks.filter((c) => c.names.includes('realtime'));
  assert.equal(rtOccurrences.length, 1);
  assert.ok(lazy1.size <= p.granularity.maxBytes);
});

test('反例防护：任何非超大单模块块都不超过 maxBytes；超大单模块显式告警', () => {
  const p = buildReferencePlan();
  for (const c of p.chunks) {
    if (!c.oversized) assert.ok(c.size <= p.granularity.maxBytes, `${c.id} 超限 ${c.size}`);
  }
  const overNames = p.oversized.map((o) => o.names[0]).sort();
  assert.deepEqual(overNames, ['chart-d3', 'chart-echarts']);
  assert.ok(p.warnings.some((w) => w.includes('chart-echarts')));
});

test('小共享模块低于 20KB 门限：按路由复制，复制量被统计', () => {
  const p = buildReferencePlan();
  assert.deepEqual(p.duplicated, [{ name: 'date-fmt', copies: 3, extraBytes: 24_000 }]);
  const copies = p.chunks.filter((c) => c.names.includes('date-fmt'));
  assert.equal(copies.length, 3); // home / dashboard / settings
  assert.equal(p.totals.duplicationExtraBytes, 24_000);
});

test('首屏预算过紧时判定不通过', () => {
  const p = planChunks(cloneModules(), { ...cloneOptions(), firstScreenBudgetBytes: 100_000 });
  assert.equal(p.firstScreen.ok, false);
  assert.ok(p.firstScreen.bytes > 100_000);
});

test('未知首屏路由抛错', () => {
  assert.throws(() => planChunks(cloneModules(), { ...cloneOptions(), firstScreenRoutes: ['nope'] }), RangeError);
});

test('splitChunks 上限按字节生效（修复旧实现 c.size 恒 undefined 的缺陷）', () => {
  const entries = [
    { name: 'x', deps: ['y'], size: 100 },
    { name: 'y', deps: [], size: 200 },
  ];
  const grouped = splitChunks(entries); // 无上限：依赖邻接归组
  assert.equal(grouped.length, 1);
  assert.deepEqual(grouped[0].names, ['x', 'y']);
  const capped = splitChunks(entries, { maxChunk: 150 }); // 合计 300 > 150，必须拆开
  assert.equal(capped.length, 2);
  assert.equal(capped.map((c) => c.size).sort((a, b) => a - b).join(','), '100,200');
  // 旧自检场景：4 个 size=1 独立模块、maxChunk=2 -> 至少 2 块
  const four = ['a', 'b', 'c', 'd'].map((name) => ({ name, deps: [], size: 1 }));
  assert.ok(splitChunks(four, { maxChunk: 2 }).length >= 2);
});

test('自定义反例图：三处动态引用的 live 模块归 shared-lazy 且不与无关公共库混成大 chunk', () => {
  const modules = [
    { name: 'entry', size: 40_000, deps: ['core'] },
    { name: 'core', size: 100_000, deps: [] },
    { name: 'home-page', size: 30_000, deps: ['core'] },
    { name: 'dash-page', size: 20_000, deps: ['live'], dynamicDeps: ['live'] },
    { name: 'ana-page', size: 20_000, deps: ['live'], dynamicDeps: ['live'] },
    { name: 'rep-page', size: 20_000, deps: ['live'], dynamicDeps: ['live'] },
    { name: 'live', size: 220_000, deps: ['core'], dynamic: true },
    { name: 'misc-shared', size: 150_000, deps: [], routes: ['dash', 'ana'] },
  ];
  const routes = {
    home: ['home-page'],
    dash: ['dash-page'],
    ana: ['ana-page'],
    rep: ['rep-page'],
  };
  const p = planChunks(modules, { network: 'typical-h2', entry: ['entry'], routes, firstScreenRoutes: ['home'] });
  const liveChunks = p.chunks.filter((c) => c.names.includes('live'));
  assert.equal(liveChunks.length, 1);
  assert.equal(liveChunks[0].kind, 'shared');
  assert.equal(liveChunks[0].phase, 'lazy');
  assert.ok(!p.firstScreen.chunkIds.includes(liveChunks[0].id));
  // live 220KB < max 250KB；misc-shared 与 live 路由集合不相交（misc 用 routes 声明在 dash/ana），
  // 注意 misc-shared 通过模块 routes 成为 dash/ana 种子，owner 集合与 live 相交 -> 同亲和簇但装箱受 cap
  for (const c of p.chunks) if (!c.oversized) assert.ok(c.size <= p.granularity.maxBytes);
  // 首屏 = main（entry40 + core100 = 140）+ route-home（home-page30）= 170KB，不含 live/misc
  assert.equal(p.firstScreen.bytes, 170_000);
  assert.deepEqual(p.firstScreen.chunkIds, ['main-1', 'route-home-1']);
});
