#!/usr/bin/env node
// 报表一致性三结论的可复现报告：
//   node chart/bench/report.mjs
// 打印三个交付数字、两个筛选视图的柱高对照、字体就绪采样、配色稳定性、
// 聚合取舍与画布/SVG 对照；末尾断言全部成立，失败时以非零退出码结束。

import assert from 'node:assert/strict';
import {
  CONCLUSIONS,
  SCENARIO_GLOBAL_MAX,
  SCENARIO_FONT_READY_SAMPLES,
  FONT_READY_P95_MS,
  FONT_WAIT_CAP_MS,
  fixedDelayCoverage,
  waitForScenarioFonts,
  makeFontSet,
  SCENARIO_FONT_FACES,
  COLOR_REGISTRY_LIGHT,
  COLOR_REGISTRY_DARK,
  COLOR_STABILITY,
  FILTER_STABILITY,
  OVERFLOW_DEMO,
  OVERFLOW_DEMO_ENTRY,
  AGGREGATION_DECISION,
  RENDERER_RESULTS,
  renderDeterminismReport,
} from '../src/scenario.mjs';
import { colorForDimension } from '../src/report.mjs';

const line = (s = '') => console.log(s);
const row = (k, v) => console.log(`  ${k.padEnd(30)} ${v}`);

line('================ 报表一致性 · 三结论报告 ================');
line();
line('结论 1 · 归一化基准（全局最大值，与视图无关）');
row('全局最大值（基准）', `${SCENARIO_GLOBAL_MAX}（±20% 带 ${CONCLUSIONS.normalization.toleranceBand.join(' ~ ')}）`);
row('两个视图可见最大值', `${CONCLUSIONS.normalization.comparison.viewAVisibleMax} / ${CONCLUSIONS.normalization.comparison.viewBVisibleMax}`);
row('同一柱子固定基准', `${CONCLUSIONS.normalization.comparison.fixed.viewA} / ${CONCLUSIONS.normalization.comparison.fixed.viewB}`);
row('同一柱子可见最大值', `${CONCLUSIONS.normalization.comparison.visibleMax.viewA} / ${CONCLUSIONS.normalization.comparison.visibleMax.viewB} ✗`);
line();
line('结论 2 · 字体就绪判定（fonts.ready 信号 + 逐字体 check）');
row('采样数 / p95', `${SCENARIO_FONT_READY_SAMPLES.length} / ${FONT_READY_P95_MS}ms（±20% 带 ${CONCLUSIONS.fontReadiness.toleranceBand.join(' ~ ')}）`);
row('兜底上限', `${FONT_WAIT_CAP_MS}ms（不参与判定）`);
for (const c of fixedDelayCoverage()) {
  console.log(`    固定延时 ${String(c.delayMs).padStart(4)}ms 覆盖 ${c.covered}/${c.total}（${(c.coverage * 100).toFixed(1)}%）`
    + `${c.coversP95 ? '' : '  ⚠ 低于 p95，尾部会漏'}`);
}
const ready = await waitForScenarioFonts(makeFontSet({ available: SCENARIO_FONT_FACES }));
row('字体全部就绪', JSON.stringify(ready));
line();
line('结论 3 · 配色映射（按维度标识，不按位置）');
row('固定色板槽位', `${COLOR_REGISTRY_LIGHT.slots}（±20% 带 ${CONCLUSIONS.colorMapping.toleranceBand.join(' ~ ')}）`);
row('返回顺序变化换色次数', `按位置 ${COLOR_STABILITY.byPositionChanges} 次 / 按标识 ${COLOR_STABILITY.byIdChanges} 次`);
row('筛选后幸存者换色', `${FILTER_STABILITY.allSurvivorsKeepColor}（${FILTER_STABILITY.survivorCount} 个幸存）`);
row('第 9 个维度', `${OVERFLOW_DEMO_ENTRY.id} → ${OVERFLOW_DEMO_ENTRY.color}（Other，不循环）`);
line('  维度 → 槽位（浅色 / 深色）：');
for (const a of COLOR_REGISTRY_LIGHT.assignments) {
  console.log(`    ${a.id.padEnd(12)} slot ${a.slot}  ${a.color}  ${colorForDimension(COLOR_REGISTRY_DARK, a.id)}`);
}
assert.deepEqual(COLOR_REGISTRY_LIGHT.overflow, []);
line();
line('聚合策略取舍（按变化频率定）');
row('模式 / TTL', `${AGGREGATION_DECISION.mode} / ${AGGREGATION_DECISION.ttlMs}ms`);
row('理由', AGGREGATION_DECISION.reason);
line();
line('画布 vs SVG（各算一次渲染耗时与导出质量）');
for (const c of RENDERER_RESULTS) {
  const canvas = c.candidates.find((x) => x.backend === 'canvas');
  const svg = c.candidates.find((x) => x.backend === 'svg');
  row(c.label, `画布 ${canvas.totalMs}ms(Q${canvas.quality}) vs 矢量 ${svg.totalMs}ms(Q${svg.quality}) → ${c.chosen}`);
}
line();
line('确定性（同一份数据渲染两次）');
const det = renderDeterminismReport();
row('同视图两次一致', String(det.sameViewTwiceEqual));
row('数据源顺序变化一致', String(det.reorderedSourceEqual));
row('基准 / 柱子数', `${det.baseline} / ${det.barCount}`);
line();

// ---------------------------------------------------------------------------
// 末尾硬断言
// ---------------------------------------------------------------------------
assert.equal(CONCLUSIONS.normalization.baseline, 9280);
assert.equal(CONCLUSIONS.normalization.comparison.fixed.viewA, CONCLUSIONS.normalization.comparison.fixed.viewB);
assert.notEqual(CONCLUSIONS.normalization.comparison.visibleMax.viewA, CONCLUSIONS.normalization.comparison.visibleMax.viewB);

assert.equal(CONCLUSIONS.fontReadiness.p95Ms, 1188);
assert.equal(CONCLUSIONS.fontReadiness.waitCapMs, 2376);
assert.equal(ready.ready, true);
assert.equal(ready.source, 'document.fonts.ready');

assert.equal(CONCLUSIONS.colorMapping.slots, 8);
assert.equal(COLOR_STABILITY.byIdChanges, 0);
assert.ok(COLOR_STABILITY.byPositionChanges > 0);
assert.equal(FILTER_STABILITY.allSurvivorsKeepColor, true);
assert.equal(OVERFLOW_DEMO.overflow.length, 1);
assert.equal(OVERFLOW_DEMO_ENTRY.overflow, true);
assert.equal(COLOR_REGISTRY_LIGHT.assignments.length, 8);

assert.equal(AGGREGATION_DECISION.mode, 'precomputed');
assert.ok(AGGREGATION_DECISION.ttlMs <= AGGREGATION_DECISION.updateIntervalMs);

assert.equal(RENDERER_RESULTS.find((r) => r.id === 'small').chosen, 'svg');
assert.equal(RENDERER_RESULTS.find((r) => r.id === 'large').chosen, 'canvas');
assert.equal(CONCLUSIONS.renderers.qualityDemo.chosen, 'svg');
assert.equal(CONCLUSIONS.renderers.qualityDemo.canvasQuality, 0.5);

assert.equal(det.sameViewTwiceEqual, true);
assert.equal(det.reorderedSourceEqual, true);

console.log('✅ report 全部断言通过');
