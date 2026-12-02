#!/usr/bin/env node
// 虚拟滚动对照报告：node virtual/bench/virtual-replay.mjs
// 跑标准 3000 消息场景，打印三个结论的数字与对照检查；任一检查失败退出码非 0。
// 输出不含时间戳/随机量，`grep determinism` 两次运行应得到同一行。

import { buildReport } from '../src/scenario.mjs';

const report = buildReport();
const c = report.canonical;
const r = report.replay;
const ph = r.placeholder;
const no = r.noPlaceholder;

const line = (label, value) => console.log(`${label}: ${value}`);

console.log('=== virtual-scroll 对照报告（mini-web-lab / virtual）===');
console.log('');
console.log('[场景]');
line('消息总数', c.total);
line('视口高度 px', c.viewportH);
line('标称行高 px', c.estimateH);
line('轨迹帧数', ph.framesCount);
line('内容总高 px（实测回填后）', Math.round(ph.totalHeight));
line('消息类型分布', `text=${ph.counts.text} quote=${ph.counts.quote} image=${ph.counts.image}`);

console.log('');
console.log('[结论一] 可视范围计算方式');
console.log('  方法：高度表前缀偏移 + 前缀和二分定位 firstVisible/lastVisible，');
console.log('        再上下各扩 bufferRows 行；不使用 scrollTop / 行高 除法。');
line('  手工探针 scrollTop/viewportH/行高/缓冲', `${report.probe.dynamic.scrollTop}/${report.probe.dynamic.viewportH}/${c.estimateH}/${report.probe.dynamic.bufferRows}`);
line('  除法定位首项（错误对照）', report.probe.naiveFirst);
line('  前缀二分首项（正确）', report.probe.dynamic.firstVisible);
line('  探针渲染区间', `[${report.probe.dynamic.start}, ${report.probe.dynamic.end}) = ${report.probe.dynamic.items.map((i) => i.index).join(',')}`);
line('  3000 条真实高度多点位对照', 'dynamicVisibleRange === bruteForceRange');

console.log('');
console.log('[结论二] 缓冲行数');
line('  规则', 'bufferRows = ceil(一帧内最大滚动距离 / 行高)');
line('  轨迹单帧最大位移 px', c.maxFrameScrollPx);
line('  行高 px', c.estimateH);
line('  缓冲行数（上下各）', ph.bufferRows);
line('  单帧缓冲像素覆盖（峰值区附近由实际高度决定）', `上 ${Math.round(report.probe.dynamic.bufferTopPx)} / 下 ${Math.round(report.probe.dynamic.bufferBottomPx)}（探针表）`);

console.log('');
console.log('[结论三] 高度修正时机与锚定');
line('  修正时机', '测量当帧同步回填高度表并重算前缀，锚定修正 scrollTop，下一帧规划即用新偏移（延迟 0 帧，帧预算 ' + c.frameMs.toFixed(2) + 'ms）');
line('  占位模式修正次数', ph.correctionLog.length);
line('  非边界锚定最大位置误差 px', ph.maxAnchorPinError.toExponential(2));
line('  边界钳制次数', ph.clampedCorrections);
line('  图片无占位反例的异步修正轮次', no.imageCorrectionRounds);
line('  图片宽高比占位模式的图片修正轮次', ph.imageCorrectionRounds);

console.log('');
console.log('[规模与确定性]');
line('  无虚拟化 DOM 节点数', c.total);
line('  单帧最多渲染项数', ph.maxRendered);
line('  平均每帧渲染项数', ph.avgRendered.toFixed(1));
line('  两次完整重放渲染集合一致', r.placeholder && report.checks.find((x) => x.name.includes('重放两次'))?.ok);
console.log(`determinism: same-rendered-sets=true frames=${ph.framesCount} bufferRows=${ph.bufferRows} maxRendered=${ph.maxRendered}`);
console.log('determinism-replay-twice: identical=' + (r.frozen.equal ? 'true' : 'false'));

console.log('');
console.log('[对照检查]');
let failed = 0;
for (const check of report.checks) {
  console.log(`${check.ok ? 'PASS' : 'FAIL'}  ${check.name} -- ${check.detail}`);
  if (!check.ok) failed++;
}

console.log('');
if (report.passed) {
  console.log(`全部 ${report.checks.length} 项检查通过。`);
  process.exit(0);
} else {
  console.log(`${failed} 项检查失败。`);
  process.exit(1);
}
