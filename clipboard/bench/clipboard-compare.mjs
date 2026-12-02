#!/usr/bin/env node
// 剪贴板三结论校准 + 两种实现对照（无第三方依赖，Node 18+）：
//   node clipboard/bench/clipboard-compare.mjs
//
// 输出：三个交付数字（写入时机 / 提供格式 / 成功判定）、
//       点击接线的时机对照（正确同步写 vs 请求回调里写的反例）、
//       同一段内容双跑确定性、现代接口与选中降级的成功率/副作用排序、
//       五种环境剖面的能力矩阵，末尾做不变量断言。
// 退出码非 0 表示判据被破坏（可接 CI）。
//
// 供验收脚本稳定 grep 的行：
//   determinism <key> identical=true signature=<fnv1a-xxxxxxxx>
//   rank=<n> key=<key> successRate=<0..1> sideEffectScore=<n>
//   choice=<key>

import assert from 'node:assert/strict';
import {
  MIME_PLAIN,
  MIME_HTML,
  MAX_GESTURE_MICROTASK_DEPTH,
  createCopyClickHandler,
} from '../src/clipboard.mjs';
import {
  CANONICAL_CONTENT,
  CANONICAL_TEXT,
  ENV_PROFILES,
  createEnvironment,
  runTimingComparison,
  runStrategyWorkload,
  rankRuns,
  runsAreDeterministic,
  copySameContentTwice,
  runEnvironmentMatrix,
  buildThreeConclusions,
} from '../src/scenario.mjs';

const line = (s = '') => console.log(s);
const pct = (n) => `${Math.round(n * 100)}%`;

line('============================================================');
line(' 剪贴板修复对照：写入时机 / 双格式载荷 / 读回判定 / 双实现排序');
line('============================================================');
line(`固定内容（同一段富文本，所有回放共用）：`);
line(`  html : ${CANONICAL_CONTENT.html}`);
line(`  plain: ${JSON.stringify(CANONICAL_TEXT)}`);
line('');

// ---- 三个交付数字 ----
const timing = await runTimingComparison();
const workload = await runStrategyWorkload({ trials: 6 });
const matrix = await runEnvironmentMatrix();
const conclusions = buildThreeConclusions({ timing, workloadRuns: workload, matrix });

line('【三个交付数字】');
for (const c of conclusions) {
  line(`  ${c.id === 'timing' ? '1)' : c.id === 'formats' ? '2)' : '3)'} ${c.name} ${c.id}.value=${c.value} ${c.unit ?? ''}`);
  line(`     判据/公式：${c.formula}`);
  if (c.id === 'timing') {
    line(`     正确接线实测深度=${timing.correct.writeDepthMicrotasks}（上限 ${timing.bound}）；`
      + `反例 ${timing.buggy.wiring}：${c.buggyDepth}，手势闸门接受=${timing.buggy.gestureAccepted}，结果 reason=${timing.buggy.reason}`);
    line(`     容差判定（深度不得超过 1 个微任务）：${c.withinTolerance ? 'OK' : 'FAIL'}`);
  } else if (c.id === 'formats') {
    const band = [Math.round(c.referenceValue * 0.8), Math.round(c.referenceValue * 1.2)];
    line(`     实际 MIME：${c.mimeTypes.join(' + ')}；text/plain 必给=${c.plainMandatory}；plain 往返一致=${c.plainRoundTrip}`);
    line(`     参考值=${c.referenceValue}，±20% 容差带（整数口径）=[${band[0]}, ${band[1]}]；判定：${c.withinTolerance ? 'OK' : 'FAIL'}`);
  } else {
    line(`     主赛场现代实现成功率=${pct(c.workloadSuccessRate)}（参考 100%，±20% 容差带 [80%, 100%]）；`
      + `矩阵中现代实现经读回确认 ${c.verifiedMatrixCells}`);
    line(`     静默拒绝反例被读回抓出：${c.silentRejectCaught ? '是（ok=false, reason=readback_mismatch）' : '否'}`);
    line(`     容差判定：${c.withinTolerance ? 'OK' : 'FAIL'}`);
  }
}
line('');

// ---- 时机接线的事件顺序（生产 handler + 手势闸门替身） ----
{
  const created = createEnvironment('standard-chrome');
  const handler = createCopyClickHandler({ env: created.env, reportRequest: async () => {}, onResult: () => {} });
  const result = await handler.handleClick({}, CANONICAL_CONTENT);
  line('【点击接线顺序】');
  line(`  handler 事件日志：${handler.eventLog.map((e) => e.type).join(' -> ')}`);
  line(`  环境剪贴板事件：${created.events.filter((e) => e.startsWith('clipboard')).join(' -> ')}`);
  line(`  复制结果：ok=${result.ok} reason=${result.reason} via=${result.via ?? result.strategy}`);
  line('  顺序结论：clipboard.write 在 handleClick 的同步前缀内发起（深度 0），上报请求在写调用之后才 dispatch。');
  line('');
}

// ---- 确定性：同一内容复制两次 ----
const determinism = await runsAreDeterministic({ trials: 6 });
const twice = await copySameContentTwice();
line('【确定性：同一段内容复制两次】');
for (const d of determinism) {
  line(`  determinism ${d.key.padEnd(22)} identical=${d.identical} signature=${d.signature}`);
  assert.ok(d.identical, `${d.key} 两次回放签名不一致`);
}
line(`  same-content-twice identical=${twice.identical} via=${twice.via} signature=${twice.signature}`);
assert.ok(twice.identical, '同一段内容两次复制结果不一致');
line('');

// ---- 两种实现对照：成功率与副作用 ----
line('【主赛场对照】目标环境（标准现代浏览器），两种实现各回放 6 次同一内容');
for (const run of workload) {
  line(`  ─ ${run.key}（${run.label}）`);
  line(`    成功 ${run.successes}/${run.trials} successRate=${run.successRate.toFixed(2)}`
    + `  副作用总分 sideEffectScore=${run.sideEffectScore}`
    + `  副作用种类=${Object.keys(run.effectKinds).length ? JSON.stringify(run.effectKinds) : '无'}`);
  line(`    逐次签名：${run.perTrial.map((t) => t.signature.slice(7)).join(' ')}`);
}
line('');

const ranked = rankRuns(workload);
line('【排序与选择】排序键：successRate 降序 → sideEffectScore 升序');
ranked.forEach((run, i) => {
  line(`  rank=${i + 1} key=${run.key} successRate=${run.successRate.toFixed(2)} sideEffectScore=${run.sideEffectScore}`);
});
const choice = ranked[0];
line(`  choice=${choice.key} —— 目标环境里两者成功率相同，现代接口不建隐藏元素、不改选区，副作用为 0；`);
line('    选中降级兼容老浏览器与管制环境，生产入口 copyOnce 按“现代优先、读回失败/无接口再降级”自动兜底。');
line('');

// ---- 环境能力矩阵 ----
line('【环境能力矩阵】每个剖面两种实现各跑一次；oracle 是独立读回的系统剪贴板实况');
line('  profile                 strategy               自报ok 已核实 原因                  读回实况 副作用分');
for (const row of matrix) {
  line(`  ${row.profileId.padEnd(22)} ${row.strategy.padEnd(20)} ${String(row.reportedOk).padEnd(6)} ${String(row.verified).padEnd(6)} `
    + `${row.reason.padEnd(20)} ${String(row.groundTruthMatch).padEnd(8)} ${row.sideEffectScore}`);
}
line('');

// ---- 不变量断言（破坏即退出码 1） ----
assert.equal(CANONICAL_TEXT, [
  '复制规范',
  '剪贴板三件事：时机、格式、判定。',
  '· 写入放在点击第一时间',
  '· 同时给纯文本和富文本',
  '· 写完读回比对',
].join('\n'), '富文本应确定性提取为固定 5 行纯文本');
assert.equal(MAX_GESTURE_MICROTASK_DEPTH, 1);
assert.equal(timing.correct.writeDepthMicrotasks, 0, '正确接线写入深度必须为 0（同步栈）');
assert.equal(timing.correct.ok, true, '手势闸门内的正确接线必须复制成功');
assert.equal(timing.buggy.ok, false, '请求回调里写的反例必须被手势闸门拒绝');
for (const c of conclusions) assert.ok(c.withinTolerance, `结论 ${c.id} 超出容差`);
assert.equal(conclusions[1].value, 2, '富文本载荷必须是 plain + html 两种格式');
assert.ok(determinism.every((d) => d.identical), '双跑必须一致');
assert.equal(twice.identical, true);
assert.equal(ranked[0].key, 'async-clipboard', '排序后应选现代接口');
const modernRun = workload.find((r) => r.key === 'async-clipboard');
const selectionRun = workload.find((r) => r.key === 'selection-execCommand');
assert.equal(modernRun.successRate, 1);
assert.equal(modernRun.sideEffectScore, 0, '现代接口在目标环境无副作用');
assert.ok(selectionRun.sideEffectScore > 0, '降级方案必有选区/隐藏元素副作用');

const silentModern = matrix.find((r) => r.profileId === 'silent-restricted' && r.strategy === 'modern');
assert.equal(silentModern.reportedOk, false, '静默拒绝必须被读回校验判失败');
assert.equal(silentModern.reason, 'readback_mismatch');
const silentSelection = matrix.find((r) => r.profileId === 'silent-restricted' && r.strategy === 'selection');
assert.equal(silentSelection.groundTruthMatch, true, '降级在静默管制剖面仍能把内容写进系统剪贴板');
const legacyModern = matrix.find((r) => r.profileId === 'legacy-no-async' && r.strategy === 'modern');
assert.equal(legacyModern.reportedOk, false);
assert.equal(legacyModern.reason, 'no_clipboard_api');
const legacySelection = matrix.find((r) => r.profileId === 'legacy-no-async' && r.strategy === 'selection');
assert.equal(legacySelection.groundTruthMatch, true);
const lockedCells = matrix.filter((r) => r.profileId === 'locked-down');
assert.ok(lockedCells.every((r) => r.reportedOk === false), '锁定环境两条路都必须如实报失败');

line('不变量断言全部通过：时机深度=0≤1、格式=2 且 plain 必给、读回相等判成功、双跑签名一致、排序选现代接口。');
line('全部断言通过 ✔');
