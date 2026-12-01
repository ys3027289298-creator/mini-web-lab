
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  splitFirstScreen, choosePolicy, glyphDelta, glyphSafe, charWidth,
  firstScreenMs, rankStrategies, chooseStrategy, evaluatePlan, sameVerdict,
} from '../src/font.mjs';

// 题目实测：A 1.2s、B 1.8s，差 600ms = 下载 80 + 阻塞 520
test('差异拆成下载加阻塞', () => {
  const s = splitFirstScreen(80, 520);
  assert.equal(s.totalMs, 600);
});
test('阻塞占大头', () => {
  assert.ok(Math.abs(splitFirstScreen(80, 520).blockShare - 520 / 600) < 1e-9);
  // 八成七左右
  assert.ok(splitFirstScreen(80, 520).blockShare > 0.85);
});
test('无差异时占比为 0，不除零', () => {
  assert.equal(splitFirstScreen(0, 0).blockShare, 0);
});
test('非法耗时不拆', () => {
  assert.equal(splitFirstScreen(-1, 10), null);
  assert.equal(splitFirstScreen(NaN, 10), null);
});

test('520 超过 150 的切换成本，换 FOUT', () => {
  assert.equal(choosePolicy({ blockMs: 520, switchCostMs: 150 }), 'fout');
});
test('阻塞不超过切换成本就继续等', () => {
  assert.equal(choosePolicy({ blockMs: 100, switchCostMs: 150 }), 'wait');
});
test('恰好等于成本算等，不切换', () => {
  assert.equal(choosePolicy({ blockMs: 150, switchCostMs: 150 }), 'wait');
});

test('字形差值是总宽度差', () => {
  assert.equal(glyphDelta(1000, 1010), 10);
});
test('差值小于一个字宽才安全', () => {
  assert.equal(glyphSafe({ widthA: 1000, widthB: 1010, charWidth: 20 }), true);
});
test('差值达到一个字宽不安全', () => {
  assert.equal(glyphSafe({ widthA: 1000, widthB: 1020, charWidth: 20 }), false);
});
test('缺字宽不判安全', () => {
  assert.equal(glyphSafe({ widthA: 1000, widthB: 1000 }), false);
});
test('字宽从实测宽度摊出', () => {
  assert.equal(charWidth(400, 20), 20);
});

test('等字体把下载算进首屏', () => {
  assert.equal(firstScreenMs({ waitForFont: true, downloadMs: 80, blockMs: 520 }), 600);
});
test('系统字体下载不阻塞首屏', () => {
  assert.equal(firstScreenMs({ waitForFont: false, downloadMs: 80, blockMs: 0 }), 0);
});

test('三方案先比首屏再比切换次数', () => {
  const ranked = rankStrategies([
    { name: 'wait', waitForFont: true, downloadMs: 80, blockMs: 520, switches: 0 },
    { name: 'system', waitForFont: false, blockMs: 0, switches: 1 },
    { name: 'subset', waitForFont: true, downloadMs: 40, blockMs: 120, switches: 1 },
  ]);
  assert.deepEqual(ranked.map((r) => r.name), ['system', 'subset', 'wait']);
});
test('首屏相同时切换少的在前', () => {
  const ranked = rankStrategies([
    { name: 'a', blockMs: 100, switches: 2 },
    { name: 'b', blockMs: 100, switches: 1 },
  ]);
  assert.deepEqual(ranked.map((r) => r.name), ['b', 'a']);
});
test('空候选没有选择', () => {
  assert.equal(chooseStrategy([]), null);
});

test('计划：FOUT 且字形安全才真正切换', () => {
  const p = evaluatePlan({ downloadMs: 80, blockMs: 520, widthA: 1000, widthB: 1010, charWidth: 20 });
  assert.equal(p.policy, 'fout');
  assert.equal(p.glyphSafe, true);
  assert.equal(p.action, 'fout');
});
test('计划：字形差太大，即使该换也继续等', () => {
  const p = evaluatePlan({ downloadMs: 80, blockMs: 520, widthA: 1000, widthB: 1060, charWidth: 20 });
  assert.equal(p.glyphSafe, false);
  assert.equal(p.action, 'wait');
});
test('计划：阻塞不够大就等，不看字形', () => {
  const p = evaluatePlan({ downloadMs: 80, blockMs: 100, widthA: 1000, widthB: 1000, charWidth: 20 });
  assert.equal(p.policy, 'wait');
  assert.equal(p.action, 'wait');
});

test('重复测量结论一致即稳定', () => {
  const p1 = evaluatePlan({ downloadMs: 80, blockMs: 520, widthA: 1000, widthB: 1010, charWidth: 20 });
  const p2 = evaluatePlan({ downloadMs: 80, blockMs: 520, widthA: 1000, widthB: 1012, charWidth: 20 });
  assert.deepEqual(sameVerdict([p1, p2]), { stable: true, action: 'fout' });
});
test('换样本句结论翻转即不稳定', () => {
  const p1 = evaluatePlan({ downloadMs: 80, blockMs: 520, widthA: 1000, widthB: 1010, charWidth: 20 });
  const p2 = evaluatePlan({ downloadMs: 80, blockMs: 520, widthA: 1000, widthB: 1060, charWidth: 20 });
  assert.equal(sameVerdict([p1, p2]).stable, false);
});
