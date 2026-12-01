#!/usr/bin/env node
// 参考场景分块计划报告：node build/bench/plan-report.mjs
// 输出题目要求的三个数与完整分块表，供 DESIGN.md 与验收复算。
import {
  buildReferencePlan,
  optimalChunkBytes,
  granularityCost,
  NETWORK_PROFILES,
  formatBytes,
} from '../src/build.mjs';

const plan = buildReferencePlan();

console.log('# 代码分割参考计划报告\n');
console.log('## 网络剖面 -> 最优粒度 g* = B·t');
for (const [key, p] of Object.entries(NETWORK_PROFILES)) {
  const g = Math.round(optimalChunkBytes(key));
  console.log(`- ${key.padEnd(11)} ${p.label.padEnd(42)} g* = ${String(g).padStart(7)} B = ${formatBytes(g)}`);
}

console.log(`\n## 三个结论数（默认剖面 ${plan.network.key}）`);
console.log(`1. 分割粒度 target = ${plan.granularity.targetBytes} B (${formatBytes(plan.granularity.targetBytes)})，硬上限 max = ${plan.granularity.maxBytes} B (${formatBytes(plan.granularity.maxBytes)})`);
console.log(`2. 公共依赖策略 ${plan.policy.id}：minRoutes=${plan.policy.minRoutes}，minBytes=${plan.policy.minBytes} B (${formatBytes(plan.policy.minBytes)})，capFactor=${plan.policy.capFactor}，eagerVendor=${plan.policy.eagerVendor}`);
console.log(`3. 首屏体积上界 budget = ${plan.budgetBytes} B (${formatBytes(plan.budgetBytes)})；实测首屏 ${plan.firstScreen.bytes} B (${formatBytes(plan.firstScreen.bytes)}) / gzip≈${plan.firstScreen.gzip} B / ${plan.firstScreen.chunkCount} 请求，ok=${plan.firstScreen.ok}`);

const cost = granularityCost({ totalBytes: plan.totals.uniqueBytes, chunkBytes: plan.granularity.targetBytes, network: plan.network.key });
console.log(`\n## 等式核对（全图 ${formatBytes(plan.totals.uniqueBytes)}，按目标粒度均匀切）`);
console.log(JSON.stringify(cost, null, 2));

console.log(`\n## 分块表（共 ${plan.totals.chunkCount} 块；唯一代码 ${formatBytes(plan.totals.uniqueBytes)}，产物合计 ${formatBytes(plan.totals.emittedBytes)}，复制冗余 ${formatBytes(plan.totals.duplicationExtraBytes)}）`);
console.log('id'.padEnd(22), 'kind'.padEnd(7), 'phase'.padEnd(8), 'size'.padStart(9), 'gzip'.padStart(9), 'modules');
for (const c of plan.chunks) {
  console.log(
    c.id.padEnd(22),
    c.kind.padEnd(7),
    (c.phase ?? '-').padEnd(8),
    formatBytes(c.size).padStart(9),
    formatBytes(c.gzip).padStart(9),
    (c.oversized ? '[OVERSIZED] ' : '') + c.names.join(','),
  );
}

console.log('\n## 首屏块');
for (const id of plan.firstScreen.chunkIds) {
  const c = plan.chunks.find((x) => x.id === id);
  console.log(`- ${id} ${formatBytes(c.size)} -> ${c.names.join(', ')}`);
}

console.log('\n## 复制 / 超大块 / 告警');
console.log('duplicated:', JSON.stringify(plan.duplicated));
console.log('oversized:', JSON.stringify(plan.oversized, null, 2));
for (const w of plan.warnings) console.log('warn:', w);
