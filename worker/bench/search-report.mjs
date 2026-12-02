#!/usr/bin/env node
// 搜索框卡顿修复：三个交付数字校准 + 两种线程模型实测对照 + 双跑确定性。
// 无第三方依赖，Node 18+：node worker/bench/search-report.mjs
// 退出码非 0 表示判据被破坏（可接 CI）。
//
// 供验收脚本稳定 grep 的行：
//   conclusion=transfer ...
//   conclusion=debounce ...
//   conclusion=cancel ...
//   transfer-cost ...
//   determinism replay ...
//   model rank=<n> model=<key> latencyMedianMs=<n> complexityScore=<n>
//   choice=<key>

import assert from 'node:assert/strict';
import { RECORD_COUNT, STRIDE, TRANSFER_THRESHOLD_BYTES } from '../src/catalog.mjs';
import { ABORT_CHUNK_RECORDS } from '../src/search-worker-core.mjs';
import {
  CANONICAL_QUERY,
  CANONICAL_MEAN_GAP_MS,
  CANONICAL_DEBOUNCE_MS,
  CANONICAL_GAPS_MS,
  transferConclusion,
  debounceConclusion,
  cancelConclusion,
  measureTransferCosts,
  replayTwiceAreDeterministic,
  runModelComparison,
  selectThreadModel,
  complexityScore,
  canonicalOracle,
  measureLegacyScan,
} from '../src/scenario.mjs';
import { resultSignature } from '../src/fuzzy.mjs';

const line = (s = '') => console.log(s);
const band = (v) => [Math.round(v * 0.8), Math.round(v * 1.2)];

line('============================================================');
line(' 五万候选模糊搜索：Worker 转移 / 防抖窗口 / 序号取消 / 线程模型选型');
line('============================================================');
line(`固定场景：records=${RECORD_COUNT} stride=${STRIDE}B query=${JSON.stringify(CANONICAL_QUERY)}`);
line(`按键间隔序列=[${CANONICAL_GAPS_MS.join(',')}]ms 平均=${CANONICAL_MEAN_GAP_MS}ms`);
line('');

// ---- 结论 1：数据传递方式 ----
const tConcl = transferConclusion();
line('【结论 1 · 数据传递方式】');
line(`  公式：${tConcl.formula}`);
line(`  plan.mode=${tConcl.plan.mode} payloadMiB=${tConcl.plan.payloadMiB.toFixed(2)} ratioOverThreshold=${tConcl.plan.ratioOverThreshold.toFixed(2)}`);
const costs = await measureTransferCosts();
line(`  transfer-cost objectGraphBytes=${costs.objectGraphBytes} objectBytesPerRecord=${costs.objectBytesPerRecord.toFixed(1)}`
  + ` objectCloneMedianMs=${costs.cloneObjectMedianMs}（5 次样本 ${costs.cloneObjectSamplesMs.join('/')}）`);
line(`  transfer-cost packedBytes=${costs.packedBytes} packedCloneMedianMs=${costs.cloneBufferMedianMs}`
  + `（样本 ${costs.cloneBufferSamplesMs.join('/')}） transferHandoffMedianMs=${costs.transferHandoffMedianMs}`
  + `（样本 ${costs.transferHandoffSamplesMs.join('/')}）`);
line(`  conclusion=transfer mode=${tConcl.value} payloadBytes=${tConcl.referencePayloadBytes} bytesPerRecord=${STRIDE}`
  + ` records=${RECORD_COUNT} thresholdBytes=${TRANSFER_THRESHOLD_BYTES} thresholdBand=[${TRANSFER_THRESHOLD_BYTES * 0.8},${TRANSFER_THRESHOLD_BYTES * 1.2}]`);
line('  解读：5 万条对象图结构化克隆一次就要 ~60–260ms 且序列化体积 ~5.4MB（约 109B/条）；');
line('        定长打包后 6.4MB（128B/条）走 Transferable 一次性转移，交接是所有权移动、不做序列化复制，');
line('        原 ArrayBuffer 在主线程立即 detach（byteLength=0），Worker 持有目录，后续查询只发字符串。');
line('');

// ---- 结论 2：防抖窗口 ----
const dConcl = debounceConclusion();
line('【结论 2 · 防抖窗口】');
line(`  公式：${dConcl.formula}`);
line(`  conclusion=debounce meanGapMs=${CANONICAL_MEAN_GAP_MS} factor=${dConcl.factor} windowMs=${CANONICAL_DEBOUNCE_MS}`
  + ` min=${dConcl.min} max=${dConcl.max} band=[${dConcl.toleranceBand[0]},${dConcl.toleranceBand[1]}]`);
line('  解读：canonical 序列 9 个间隔都在 110–170ms，均小于 210ms，连续敲键期间定时器每次重置、不触发计算；');
line('        最后一键后安静 210ms 才跑一次；210ms 落在搜索框常用 150–300ms 区间，既不每键必算也不迟钝。');
line('');

// ---- 确定性：同一串按键重放两次 ----
const det = await replayTwiceAreDeterministic();
const oracleSig = resultSignature(canonicalOracle(CANONICAL_QUERY));
line('【确定性 · 同串按键重放两次（虚拟时钟 + 生产评分内核）】');
line(`  determinism replay identical=${det.identical} signature=${det.signature} oracleSignature=${oracleSig} coalescedRuns=${det.runsPerReplay}`);
line(`  两次渲染签名：${det.passSignatures[0]}`);
line(`                ${det.passSignatures[1]}`);
line('');

// ---- 迁移前基线：同一评分内核在主线程对象数组上同步全扫 ----
const legacy = measureLegacyScan();
line('【迁移前基线 · 主线程同步全扫（与 Worker 同评分内核、同目录、同查询）】');
line(`  legacy-scan mainThreadSyncMedianMs=${legacy.medianMs} 样本=[${legacy.samples.join('/')}]`);
line('  这段时间主线程被同步占用、无法响应输入与渲染——即题面性能面板上的 ~300ms 同步块；');
line('  迁移后主线程每次查询只做 postMessage（微秒级）与 20 条结果的 DOM 渲染。');
line('');

// ---- 两种线程模型实测对照 ----
line('【线程模型对照 · 真实 node:worker_threads，同一目录同一查询，warmup 后 7 次】');
const comparison = await runModelComparison({ trials: 7 });
const { serial, sharded, decision } = comparison;
line(`  serial  ：单次查询中位 ${serial.latencyMedianMs}ms p95 ${serial.latencyP95Ms}ms`
  + `（Worker 内扫描中位 ${serial.workerScanMedianMs}ms，RT 样本 ${serial.latencySamplesMs.join('/')}）`);
line(`           取消往返中位 ${serial.abortMedianMs}ms，停止时已扫 ${serial.abortScanned} 条（块粒度 ${ABORT_CHUNK_RECORDS}）`);
line(`  sharded ：${sharded.shards} 分片并行，单次查询中位 ${sharded.latencyMedianMs}ms p95 ${sharded.latencyP95Ms}ms`
  + `（RT 样本 ${sharded.latencySamplesMs.join('/')}）`);
line(`           全分片取消往返中位 ${sharded.abortMedianMs}ms，最大已扫 ${sharded.abortScanned} 条`);
for (const r of decision.latencyRank) {
  line(`  model rank=${r.rank} axis=latency model=${r.model} latencyMedianMs=${r.latencyMedianMs}`);
}
for (const r of decision.complexityRank) {
  line(`  model rank=${r.rank} axis=complexity model=${r.model} complexityScore=${r.complexityScore}`);
}
line(`  复杂度检查单加权：serial=${complexityScore('serial')}（1 进程/1 通道/6 类协议/1 取消目标）；`
  + `sharded=${complexityScore('sharded')}（4 进程/4 通道 + 扇出 + 合并 + 4 取消目标 + 分片编码）`);
line(`  选择规则：${decision.rule}，延迟预算门=${decision.budgetMs}ms（题面 300ms 同步块尺度）`);
line(`  choice=${decision.choice}（serial 中位 ${serial.latencyMedianMs}ms；sharded 中位 ${sharded.latencyMedianMs}ms；`
  + `serial ${serial.latencyMedianMs <= decision.budgetMs ? '在预算门内' : '超预算门'}）`);
line('');

// ---- 结论 3：取消与丢弃规则（挂上实测取消延迟） ----
const cConcl = cancelConclusion({ medianMs: serial.abortMedianMs });
line('【结论 3 · 取消与丢弃规则】');
for (const ruleLine of cConcl.rule.split('\n')) line(`  ${ruleLine}`);
line(`  conclusion=cancel rule=seq-latest-only chunkRecords=${ABORT_CHUNK_RECORDS} chunkFraction=${cConcl.chunkFraction}`
  + ` serialAbortMedianMs=${serial.abortMedianMs} shardedAbortMedianMs=${sharded.abortMedianMs}`);
line('');

// ---- 不变量断言（破坏即退出码 1） ----
assert.equal(tConcl.withinTolerance, true, '结论1 传递方式必须是 transfer');
assert.equal(tConcl.plan.payloadBytes, 6_400_000, '公式值必须是 128×50000=6.4MB');
assert.equal(tConcl.plan.mode, 'transfer');
assert.ok(costs.objectGraphBytes > costs.packedBytes * 0.8, '对象图序列化体积应与打包缓冲同量级或更大');
assert.ok(costs.cloneObjectMedianMs > costs.cloneBufferMedianMs, '克隆 5 万对象应显著慢于克隆打包缓冲');

assert.equal(CANONICAL_MEAN_GAP_MS, 140);
assert.equal(CANONICAL_DEBOUNCE_MS, 210);
assert.deepEqual(dConcl.toleranceBand, band(210));
assert.ok(dConcl.value >= dConcl.toleranceBand[0] && dConcl.value <= dConcl.toleranceBand[1]);

assert.equal(det.identical, true, '同一按键序列两次回放最终结果必须相同');
assert.equal(det.runsPerReplay, 1, 'canonical 序列间隔都小于窗口，应合并为一次查询');
assert.equal(det.signature, oracleSig, '回放最终结果必须等于纯函数 oracle');

// 时序类断言只钉稳健的相对关系与规则契约；绝对延迟随机器负载波动，
// 选型标签由事先固定的规则从本次实测值导出（见 scenario.selectThreadModel）。
assert.ok(sharded.latencyMedianMs < serial.latencyMedianMs, '分片并行单次查询应快于单 Worker 串行');
assert.ok(complexityScore('serial') < complexityScore('sharded'), '单 Worker 实现复杂度必须更低');
assert.equal(decision.choice, selectThreadModel(comparison.metrics).choice, 'choice 必须等于规则输出');
if (serial.latencyMedianMs <= decision.budgetMs) {
  assert.equal(decision.choice, 'serial', '串行在预算门内时应选复杂度最低的单 Worker');
} else {
  assert.equal(decision.choice, 'sharded', '串行超预算时规则应改选分片并行');
}
// 题面 300ms 面板读数本身有约两成波动；本环境实测串行中位应落在 300×1.2 的上带内。
assert.ok(serial.latencyMedianMs <= 300 * 1.2, `串行中位 ${serial.latencyMedianMs}ms 应在题面 300ms 的 ±20% 上带内`);
assert.ok(serial.abortScanned <= ABORT_CHUNK_RECORDS * 2, '协作取消应在两个块内停止');
assert.ok(sharded.abortScanned <= ABORT_CHUNK_RECORDS * 2, '分片取消同样应在块粒度内停止');

line(`规则契约校验通过：本次实测 choice=${decision.choice}（预算门 ${decision.budgetMs}ms；`
  + `串行中位 ${serial.latencyMedianMs}ms${serial.latencyMedianMs <= decision.budgetMs ? ' 在门内' : ' 超门'}，`
  + `分片中位 ${sharded.latencyMedianMs}ms）。`);
line('不变量断言全部通过：6.4MB 走转移、防抖 210ms、双跑签名一致、');
line(`  串行 ${serial.latencyMedianMs}ms / 分片 ${sharded.latencyMedianMs}ms、取消块内停止、选型按规则输出 choice=${decision.choice}。`);
line('全部断言通过 ✔');
