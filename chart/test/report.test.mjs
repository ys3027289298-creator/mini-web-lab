import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import {
  globalMax,
  normalizeValue,
  normalizeSeries,
  normalizeByVisibleMax,
  barHeight,
  waitForFonts,
  percentileNearestRank,
  fontReadyP95,
  fontWaitCap,
  PALETTE_LIGHT,
  PALETTE_DARK,
  PALETTE_SLOTS,
  OTHER_COLOR,
  stableHash,
  slotForId,
  buildColorRegistry,
  colorForDimension,
  chooseAggregation,
  aggregateByDimension,
  compareRenderers,
  estimateCanvas,
  estimateSvg,
  canvasExportQuality,
  buildChartModel,
} from '../src/report.mjs';
import {
  SCENARIO_DIMENSIONS,
  SCENARIO_GLOBAL_MAX,
  SCENARIO_VIEW_A,
  SCENARIO_VIEW_B,
  BASELINE_COMPARISON,
  SCENARIO_FONT_FACES,
  SCENARIO_FONT_READY_SAMPLES,
  FONT_READY_P95_MS,
  FONT_WAIT_CAP_MS,
  fixedDelayCoverage,
  waitForScenarioFonts,
  makeFontSet,
  SCENARIO_SOURCE_ORDER_A,
  SCENARIO_SOURCE_ORDER_B,
  COLOR_REGISTRY_LIGHT,
  COLOR_REGISTRY_DARK,
  COLOR_STABILITY,
  FILTER_STABILITY,
  OVERFLOW_DEMO,
  OVERFLOW_DEMO_ENTRY,
  AGGREGATION_FREQUENCY,
  AGGREGATION_DECISION,
  RENDERER_RESULTS,
  CONCLUSIONS,
  renderDeterminismReport,
  buildReport,
} from '../src/scenario.mjs';

const benchPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../bench/report.mjs');

const within20pct = (value, reference) => value >= reference * 0.8 && value <= reference * 1.2;

// ---------------------------------------------------------------------------
// 结论 1：归一化基准 —— 全局最大值，与当前视图无关
// ---------------------------------------------------------------------------

test('全局最大值由整份数据定出，不是可见点', () => {
  assert.equal(SCENARIO_GLOBAL_MAX, 9280);
  assert.equal(globalMax([1, 2, 3]), 3);
  assert.equal(globalMax([-5, -1]), 0); // 空/负数据基准兜底为 0
  assert.equal(globalMax([]), 0);
  assert.equal(normalizeValue(3, 3), 1);
});

test('数字 1：同一根柱子在两个筛选视图里柱高相同（固定基准）', () => {
  const c = BASELINE_COMPARISON;
  assert.deepEqual(c.fixed.viewA, c.fixed.viewB);
  assert.equal(c.fixed.viewA, normalizeValue(c.sharedValue, SCENARIO_GLOBAL_MAX));
  assert.ok(within20pct(SCENARIO_GLOBAL_MAX, 9280));
});

test('反例：按可见点最大值归一，同一根柱子两个视图高度不同（这就是题面现象）', () => {
  const c = BASELINE_COMPARISON;
  assert.notEqual(c.visibleMax.viewA, c.visibleMax.viewB);
});

test('柱高 = 比例 × 绘图区高度，比例 = 值 / 全局最大值', () => {
  const h = barHeight(4320, SCENARIO_GLOBAL_MAX, 280);
  assert.equal(h, barHeight(4320, SCENARIO_GLOBAL_MAX, 280)); // 纯函数
  assert.ok(Math.abs(h - 4320 / SCENARIO_GLOBAL_MAX * 280) < 1e-4);
  assert.equal(barHeight(9280, SCENARIO_GLOBAL_MAX, 280), 280);
  assert.equal(barHeight(0, SCENARIO_GLOBAL_MAX, 280), 0);
});

test('非法基准不产生 NaN：基准 <= 0 归一为 0', () => {
  assert.equal(normalizeValue(5, 0), 0);
  assert.equal(normalizeValue(5, -1), 0);
  assert.equal(normalizeValue('x', 10), 0);
  assert.equal(barHeight(5, 10, -280), 0);
});

test('normalizeSeries 默认使用整个数组的最大值，显式基准可覆盖', () => {
  const values = [2, 4, 8];
  assert.deepEqual(normalizeSeries(values), [0.25, 0.5, 1]);
  assert.deepEqual(normalizeSeries(values, 16), [0.125, 0.25, 0.5]);
  // 错误基线：同一个值 4，在两个可见集合里算出的比例不同
  const fromSetA = normalizeByVisibleMax([4, 8]);
  const fromSetB = normalizeByVisibleMax([2, 4]);
  assert.equal(fromSetA[0], 0.5); // 4 / 8
  assert.equal(fromSetB[1], 1); // 4 / 4：同一根柱子换了高度
});

// ---------------------------------------------------------------------------
// 结论 2：字体就绪判定 —— 等 fonts.ready 信号 + 逐字体 check
// ---------------------------------------------------------------------------

test('数字 2：font-ready 间隔 p95 = 1188ms，兜底上限 2376ms', () => {
  assert.equal(SCENARIO_FONT_READY_SAMPLES.length, 24);
  assert.equal(FONT_READY_P95_MS, 1188);
  assert.equal(FONT_WAIT_CAP_MS, 2376);
  assert.ok(within20pct(FONT_READY_P95_MS, 1188));
  assert.deepEqual(CONCLUSIONS.fontReadiness.toleranceBand, [950.4, 1425.6]);
});

test('分位用最近秩，样本任意次计算结果相同', () => {
  assert.equal(percentileNearestRank([1, 2, 3, 4, 5], 95), 5);
  assert.equal(percentileNearestRank([], 50), null);
  assert.throws(() => percentileNearestRank([1], 101), RangeError);
  assert.equal(fontReadyP95(SCENARIO_FONT_READY_SAMPLES), fontReadyP95([...SCENARIO_FONT_READY_SAMPLES]));
});

test('固定延时不是判定：低于 p95 的延时覆盖不到 p95', () => {
  const rows = fixedDelayCoverage();
  for (const row of rows) assert.equal(row.coversP95, row.delayMs >= FONT_READY_P95_MS);
  const byDelay = Object.fromEntries(rows.map((r) => [r.delayMs, r]));
  assert.equal(byDelay[600].coversP95, false); // 只覆盖 83% 会话
  assert.equal(byDelay[900].coversP95, false); // 覆盖率再高，仍漏掉尾部
  assert.equal(byDelay[1200].coversP95, true);
});

test('所有字体面 check 通过才 ready；缺任何一个都返回 missing 并阻止导出', async () => {
  const all = makeFontSet({ available: SCENARIO_FONT_FACES });
  assert.equal((await waitForScenarioFonts(all)).ready, true);
  const partial = makeFontSet({ available: [SCENARIO_FONT_FACES[0]] });
  const r = await waitForScenarioFonts(partial);
  assert.equal(r.ready, false);
  assert.deepEqual(r.missing, [SCENARIO_FONT_FACES[1]]);
  assert.equal(r.source, 'document.fonts.ready');
});

test('字体集不提供 ready Promise 时拒绝，而不是退化成固定延时', async () => {
  await assert.rejects(() => waitForScenarioFonts({ check: () => true }), TypeError);
  await assert.rejects(() => waitForScenarioFonts({ ready: 42, check: () => true }), TypeError);
});

test('无样本时 p95 与上限为 null，不抛错', () => {
  assert.equal(fontReadyP95([]), null);
  assert.equal(fontWaitCap([]), null);
});

// ---------------------------------------------------------------------------
// 结论 3：配色映射 —— 按维度标识，不按位置
// ---------------------------------------------------------------------------

test('数字 3：固定色板 8 槽，不循环不生成', () => {
  assert.equal(PALETTE_SLOTS, 8);
  assert.equal(PALETTE_LIGHT.length, 8);
  assert.equal(PALETTE_DARK.length, 8);
  assert.ok(within20pct(PALETTE_SLOTS, 8));
});

test('稳定散列对同一标识恒定，槽位只由标识决定', () => {
  assert.equal(stableHash('dim-na'), stableHash('dim-na'));
  assert.equal(slotForId('dim-na'), slotForId('dim-na'));
  assert.ok(slotForId('dim-na') >= 0 && slotForId('dim-na') < PALETTE_SLOTS);
});

test('返回顺序变化时不换色：按位置换 12 次，按标识换 0 次', () => {
  assert.equal(COLOR_STABILITY.byIdChanges, 0);
  assert.ok(COLOR_STABILITY.byPositionChanges > 0);
  const example = COLOR_STABILITY.byIdExample;
  assert.equal(example.orderA, example.orderB);
  assert.notEqual(COLOR_STABILITY.byPositionExample.orderA, COLOR_STABILITY.byPositionExample.orderB);
});

test('同一维度目录、不同来源顺序建出的注册表完全一致', () => {
  const a = buildColorRegistry(SCENARIO_SOURCE_ORDER_A);
  const b = buildColorRegistry(SCENARIO_SOURCE_ORDER_B);
  for (const id of SCENARIO_SOURCE_ORDER_A) {
    assert.equal(colorForDimension(a, id), colorForDimension(b, id), id);
    assert.equal(a.byId[id].slot, b.byId[id].slot, id);
  }
});

test('筛选不重新着色：注册表按数据源维度目录建，幸存者颜色不变', () => {
  assert.equal(FILTER_STABILITY.allSurvivorsKeepColor, true);
  assert.equal(FILTER_STABILITY.survivorCount, SCENARIO_VIEW_B.visibleIds.length);
  // 反例说明：若按可见集合重建，冲突消解会挪动部分槽位
  assert.ok(FILTER_STABILITY.rebuildFromVisibleWouldMove.length > 0);
  const registry = COLOR_REGISTRY_LIGHT;
  const subset = buildColorRegistry(SCENARIO_VIEW_B.visibleIds);
  for (const id of SCENARIO_VIEW_B.visibleIds) {
    assert.equal(colorForDimension(registry, id), registry.byId[id].color);
    assert.equal(registry.byId[id].overflow, false);
  }
  // 反例注册表确实会动
  const moved = SCENARIO_VIEW_B.visibleIds.filter(
    (id) => subset.byId[id].slot !== registry.byId[id].slot,
  );
  assert.deepEqual(moved, FILTER_STABILITY.rebuildFromVisibleWouldMove);
});

test('8 个维度各占一槽且颜色互不相同', () => {
  const colors = COLOR_REGISTRY_LIGHT.assignments.map((a) => a.color);
  assert.equal(colors.length, 8);
  assert.equal(new Set(colors).size, 8);
  assert.deepEqual(COLOR_REGISTRY_LIGHT.overflow, []);
});

test('超过 8 个维度折到 Other：第 9 个变灰，不循环', () => {
  assert.equal(OVERFLOW_DEMO.overflow.length, 1);
  assert.equal(OVERFLOW_DEMO_ENTRY.id, OVERFLOW_DEMO.overflow[0]);
  assert.equal(OVERFLOW_DEMO_ENTRY.overflow, true);
  assert.equal(OVERFLOW_DEMO_ENTRY.slot, null);
  assert.equal(OVERFLOW_DEMO_ENTRY.color, OTHER_COLOR.light);
  assert.notEqual(OVERFLOW_DEMO_ENTRY.color, PALETTE_LIGHT[0]);
});

test('暗色模式用同一映射、独立验证的深色色板', () => {
  assert.equal(COLOR_REGISTRY_DARK.assignments.length, 8);
  for (const entry of COLOR_REGISTRY_DARK.assignments) {
    assert.ok(PALETTE_DARK.includes(entry.color));
  }
  assert.equal(colorForDimension(COLOR_REGISTRY_DARK, 'dim-na'), COLOR_REGISTRY_DARK.byId['dim-na'].color);
});

test('未知标识返回 Other 色而不是 undefined', () => {
  assert.equal(colorForDimension(COLOR_REGISTRY_LIGHT, 'not-in-catalog'), OTHER_COLOR.light);
});

test('非法槽位/模式抛错', () => {
  assert.throws(() => buildColorRegistry([], { slots: 0 }), RangeError);
  assert.throws(() => buildColorRegistry([], { slots: 9 }), RangeError);
  assert.throws(() => buildColorRegistry([], { mode: 'sepia' }), RangeError);
  assert.throws(() => slotForId('a', 0), RangeError);
  assert.throws(() => buildChartModel([], null, { baseline: 0 }), RangeError);
});

// ---------------------------------------------------------------------------
// 聚合策略取舍：按变化频率定
// ---------------------------------------------------------------------------

test('变化慢于一次查看会话 → 预聚合，TTL = 变化间隔', () => {
  const d = chooseAggregation({ updateIntervalMs: 900000, viewSessionP50Ms: 240000 });
  assert.equal(d.mode, 'precomputed');
  assert.equal(d.ttlMs, 900000);
  assert.equal(AGGREGATION_DECISION.mode, 'precomputed');
  assert.ok(AGGREGATION_DECISION.ttlMs <= AGGREGATION_FREQUENCY.updateIntervalMs);
});

test('变化快于一次查看会话 → 实时算，不缓存', () => {
  const d = chooseAggregation({ updateIntervalMs: 30000, viewSessionP50Ms: 240000 });
  assert.equal(d.mode, 'realtime');
  assert.equal(d.ttlMs, 0);
});

test('非法频率输入抛错', () => {
  assert.throws(() => chooseAggregation({ updateIntervalMs: 0, viewSessionP50Ms: 1 }), RangeError);
  assert.throws(() => chooseAggregation({ updateIntervalMs: 1, viewSessionP50Ms: -1 }), RangeError);
});

test('维度汇总与行顺序无关，结果完全相同', () => {
  const rows = [
    { dimension: 'a', value: 1 }, { dimension: 'b', value: 2 }, { dimension: 'a', value: 3 },
  ];
  assert.deepEqual(aggregateByDimension(rows), aggregateByDimension([...rows].reverse()));
  assert.deepEqual(aggregateByDimension(rows), [
    { dimension: 'a', value: 4 }, { dimension: 'b', value: 2 },
  ]);
});

// ---------------------------------------------------------------------------
// 画布 vs SVG：渲染耗时 + 导出质量，按两项排序
// ---------------------------------------------------------------------------

test('画布导出质量由导出倍率决定：1× 低于 2× 要求则不过线', () => {
  assert.equal(canvasExportQuality({ exportScale: 1, requiredScale: 2 }), 0.5);
  assert.equal(canvasExportQuality({ exportScale: 2, requiredScale: 2 }), 1);
  assert.equal(canvasExportQuality({ exportScale: 3, requiredScale: 2 }), 1);
});

test('两种规模各选一个：少点时矢量，多点时画布', () => {
  const byId = Object.fromEntries(RENDERER_RESULTS.map((r) => [r.id, r]));
  assert.equal(byId.small.chosen, 'svg');
  assert.equal(byId.large.chosen, 'canvas');
  // 少点：两种方案质量都过线，按耗时选矢量
  const small = byId.small.ranked;
  assert.equal(small[0].quality, small[1].quality);
  assert.ok(small[0].totalMs <= small[1].totalMs);
  // 多点：画布渲染明显更快
  const large = byId.large.candidates;
  const canvas = large.find((c) => c.backend === 'canvas');
  const svg = large.find((c) => c.backend === 'svg');
  assert.ok(svg.renderMs > canvas.renderMs);
});

test('质量不过线时质量优先于耗时：1× 导出场景选矢量', () => {
  const demo = CONCLUSIONS.renderers.qualityDemo;
  assert.equal(demo.canvasQuality, 0.5);
  assert.equal(demo.svgQuality, 1);
  assert.equal(demo.chosen, 'svg');
});

test('估算函数是纯函数，同参数同结果；非法输入抛错', () => {
  const opts = { points: 500, width: 800, height: 400 };
  assert.deepEqual(estimateCanvas(opts), estimateCanvas(opts));
  assert.deepEqual(estimateSvg(opts), estimateSvg(opts));
  assert.throws(() => estimateCanvas({ points: -1, width: 800, height: 400 }), RangeError);
  assert.throws(() => estimateSvg({ points: -1 }), RangeError);
});

test('排序在质量相同时按总耗时升序，并按后端名稳定裁决', () => {
  const r = compareRenderers({ points: 500, width: 800, height: 400 });
  assert.equal(r.ranked.length, 2);
  assert.ok(r.ranked[0].totalMs <= r.ranked[1].totalMs);
  assert.equal(r.chosen, r.ranked[0].backend);
});

// ---------------------------------------------------------------------------
// 确定性：同一份数据渲染两次 → 同一份图形
// ---------------------------------------------------------------------------

test('同视图渲染两次、数据源返回顺序变化，图形与配色完全一致', () => {
  const d = renderDeterminismReport();
  assert.equal(d.sameViewTwiceEqual, true);
  assert.equal(d.reorderedSourceEqual, true);
  assert.equal(d.baseline, SCENARIO_GLOBAL_MAX);
});

test('buildChartModel 默认基准是全局最大值，颜色按标识', () => {
  const series = SCENARIO_DIMENSIONS.map(({ id, label, total }) => ({ id, label, total }));
  const model = buildChartModel(series);
  assert.equal(model.baseline, SCENARIO_GLOBAL_MAX);
  assert.equal(model.bars.length, 8);
  for (const bar of model.bars) {
    assert.equal(bar.color, colorForDimension(COLOR_REGISTRY_LIGHT, bar.id));
    assert.equal(bar.ratio, normalizeValue(bar.value, SCENARIO_GLOBAL_MAX));
  }
});

test('不传 visibleIds 等于全部可见；传了只画可见的，但基准不缩水', () => {
  const series = SCENARIO_DIMENSIONS.map(({ id, label, total }) => ({ id, label, total }));
  const full = buildChartModel(series);
  const filtered = buildChartModel(series, SCENARIO_VIEW_B.visibleIds);
  assert.ok(filtered.bars.length < full.bars.length);
  assert.equal(filtered.baseline, full.baseline);
  const shared = full.bars.find((b) => b.id === 'dim-de');
  const same = filtered.bars.find((b) => b.id === 'dim-de');
  assert.equal(shared.heightPx, same.heightPx);
});

test('buildReport 结构与 bench 引用一致', () => {
  const report = buildReport();
  assert.equal(report.conclusions.normalization.index, 1);
  assert.equal(report.conclusions.fontReadiness.index, 2);
  assert.equal(report.conclusions.colorMapping.index, 3);
  assert.equal(report.conclusions.normalization.baseline, SCENARIO_GLOBAL_MAX);
  assert.equal(report.conclusions.fontReadiness.p95Ms, FONT_READY_P95_MS);
  assert.equal(report.conclusions.colorMapping.slots, PALETTE_SLOTS);
});

// ---------------------------------------------------------------------------
// bench 报告：运行成功、末尾断言通过（退出码 0）
// ---------------------------------------------------------------------------

test('bench 报告可复现且断言全过', () => {
  const out = execFileSync(process.execPath, [benchPath], { encoding: 'utf8' });
  assert.match(out, /归一化|baseline/i);
  assert.match(out, /✅/);
});
