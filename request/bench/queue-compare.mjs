#!/usr/bin/env node
// 请求队列三参数校准 + 两种队列架构队头阻塞对照（无第三方依赖，Node 18+）：
//   node request/bench/queue-compare.mjs
//
// 输出：三个交付数字（并发上限 / 提权阈值 / 去重窗口）、阈值公式输入、
//       两种队列各自的队头阻塞时长与排序选择、双跑确定性校验、关键不变量断言。
// 退出码非 0 表示模型/不变量被破坏（可接 CI）。

import assert from 'node:assert/strict';
import {
  SCENARIO_REQUESTS,
  CALIBRATION,
  PROMOTE_THRESHOLD_MS,
  SCENARIO_DEDUP_WINDOW_MS,
  runComparison,
  runsAreDeterministic,
  simulateTrace,
} from '../src/scenario.mjs';
import {
  CONCURRENCY_LIMIT,
  DEDUP_WINDOW_MS,
  isIdempotentMethod,
  promoteThresholdFromStats,
} from '../src/request.mjs';

const fmt = (n) => `${n}ms`;
const line = (s) => console.log(s);

line('============================================================');
line(' 首屏 20 请求：优先级队列 / 老化提权 / 去重窗口 / 架构对照');
line('============================================================');
line(`请求序列条数：${SCENARIO_REQUESTS.length}`);
line(`域名分布：${[...new Set(SCENARIO_REQUESTS.map((r) => new URL(r.url).hostname))].join(', ')}`);
line('');

// ---- 三个数字 ----
line('【三个交付数字】');
line(`  1) 并发上限 concurrencyLimit      = ${CONCURRENCY_LIMIT}（题面：浏览器并发上限六）`);
line(`  2) 提权阈值 promoteThresholdMs    = ${PROMOTE_THRESHOLD_MS}`);
line(`     公式：高优先级平均到达间隔 ${CALIBRATION.meanHighArrivalGapMs}ms`
  + ` × 校准队列深度 ${CALIBRATION.queueDepth} = ${promoteThresholdFromStats(CALIBRATION)}ms`);
line(`     ±20% 容差带：[${Math.round(PROMOTE_THRESHOLD_MS * 0.8)}, ${Math.round(PROMOTE_THRESHOLD_MS * 1.2)}]`);
line(`  3) 去重窗口 dedupWindowMs         = ${SCENARIO_DEDUP_WINDOW_MS}（cart/summary: Cache-Control max-age=60）`);
line(`     客户端默认常量 DEDUP_WINDOW_MS = ${DEDUP_WINDOW_MS}`);
line(`     ±20% 容差带：[${Math.round(SCENARIO_DEDUP_WINDOW_MS * 0.8)}, ${Math.round(SCENARIO_DEDUP_WINDOW_MS * 1.2)}]`);
line('');

// ---- 确定性 ----
const det = runsAreDeterministic();
line('【确定性：同一序列跑两次的执行顺序】');
for (const [strategy, r] of Object.entries(det)) {
  line(`  ${strategy.padEnd(12)} identical=${r.identical}  order=${r.signature}`);
  assert.ok(r.identical, `${strategy} 两次回放顺序不一致`);
}
line('');

// ---- 架构对照 ----
const comparison = runComparison();
line('【两种队列：队头阻塞时长对照（同一序列 / 同一阈值）】');
for (const run of comparison.runs) {
  const h = run.report.hol;
  line(`  ─ ${run.label}`);
  line(`    执行 ${run.report.executed}/${run.report.totalRequests}，去重命中 ${run.report.deduped}`
    + `（inflight/window 见下），提权 ${run.report.promotions.length} 次，峰值队列深度 ${run.report.peakWaiting}`);
  line(`    队头阻塞时长 holBlockMs      = ${h.holBlockMs}`);
  line(`    累计排队 totalWaitMs         = ${h.totalWaitMs}`);
  line(`    最大单次等待 maxWaitMs       = ${h.maxWaitMs}`);
  line(`    被队头阻塞波及的任务数       = ${h.headBlockedJobs}`);
  line(`    完成时刻 makespanMs          = ${run.report.makespanMs}`);
  for (const q of h.perQueue) {
    line(`      · queue ${q.queue.padEnd(28)} jobs=${q.jobs} hol=${q.holBlockMs} wait=${q.totalWaitMs} maxWait=${q.maxWaitMs}`);
  }
  line(`    执行顺序：${run.report.orderSignature}`);
  line(`    提权记录：${run.report.promotions.map((p) => `${p.id}(wait=${p.waitedMs})`).join(', ') || '无'}`);
  line(`    去重记录：${run.report.dedupHits.map((d) => `${d.id}←${d.coalescedWith}[${d.hit}]`).join(', ') || '无'}`);
  line('');
}

line('【排序与选择】（按 holBlockMs 升序）');
comparison.ranked.forEach((r, i) => {
  line(`  ${i + 1}. ${r.key.padEnd(12)} holBlockMs=${r.holBlockMs}  ${r.label}`);
});
line(`  => 选用：${comparison.chosen.key} —— ${comparison.chosen.label}`);
line('');

// ---- 不变量断言（破坏即退出码 1）----
assert.equal(SCENARIO_REQUESTS.length, 20, '场景必须是 20 个请求');
assert.equal(CONCURRENCY_LIMIT, 6, '并发上限必须是题面的 6');
assert.equal(PROMOTE_THRESHOLD_MS, CALIBRATION.meanHighArrivalGapMs * CALIBRATION.queueDepth, '阈值必须等于公式输出');
assert.equal(SCENARIO_DEDUP_WINDOW_MS, 60_000, '去重窗口必须由 max-age=60 导出');
assert.ok(PROMOTE_THRESHOLD_MS > 0, '阈值必须为正');

// 去重反例：两个相同 URL 的 POST 都必须真实执行
const single = comparison.runs.find((r) => r.key === 'single-heap').report;
const orderExecuted = new Set(single.order.map((o) => o.id));
assert.ok(orderExecuted.has('o-order1') && orderExecuted.has('o-order2'), '两个相同 POST 都必须执行');
const orderDispatches = single.timeline.filter((e) => e.type === 'dispatch' && (e.id === 'o-order1' || e.id === 'o-order2'));
assert.equal(orderDispatches.length, 2, '下单 POST 去重门不得拦截');
assert.equal(single.dedupHits.some((d) => d.id === 'd-cart2' && d.hit === 'window'), true, 'cart 重复 GET 应命中窗口去重');
assert.equal(single.dedupHits.some((d) => d.coalescedWith === 'c-cart'), true);

// 幂等门单元事实
assert.equal(isIdempotentMethod('POST'), false);
assert.equal(isIdempotentMethod('GET'), true);
assert.equal(isIdempotentMethod('put'), true);

// 并发上限：single-heap 任意时刻运行数不超过 6（由事件时间线校验）
{
  const runs = [];
  for (const e of single.timeline) {
    if (e.type === 'dispatch') runs.push({ t: e.at, delta: +1 });
    if (e.type === 'complete') runs.push({ t: e.at, delta: -1 });
  }
  runs.sort((a, b) => a.t - b.t);
  let cur = 0, peak = 0;
  for (const e of runs) { cur += e.delta; peak = Math.max(peak, cur); }
  assert.ok(peak <= CONCURRENCY_LIMIT, `single-heap 并发峰值 ${peak} 超过 ${CONCURRENCY_LIMIT}`);
  line(`并发峰值校验：single-heap peakRunning=${peak}（≤ ${CONCURRENCY_LIMIT}）OK`);
}

// 老化必须在 canonical 回放中真实触发至少一次（否则阈值公式没有被机制使用）
assert.ok(single.promotions.length >= 1, 'canonical 序列中应至少有一个低优先级任务被提权');
line(`老化提权校验：single-heap 触发 ${single.promotions.length} 次 OK`);

// 对照选择必须由数值排序得出，且胜者的 HOL 严格更小
const [a, b] = comparison.ranked;
assert.ok(a.holBlockMs <= b.holBlockMs, '排序结果非升序');
line(`架构选择校验：${a.key}(${a.holBlockMs}) ≤ ${b.key}(${b.holBlockMs}) OK`);

line('');
line('全部断言通过 ✔');
