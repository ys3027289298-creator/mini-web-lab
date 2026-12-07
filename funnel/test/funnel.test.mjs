
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classify, funnelStats, filterEntryEffective } from '../src/funnel.mjs';

test('没进过标签页的会话不进入漏斗', () => {
  assert.equal(classify(['home', 'list']), 'not_entered');
});

test('勾选之后才去列表页，算用了筛选', () => {
  assert.equal(classify(['tabs', 'filter', 'list']), 'used_filter');
});

test('没勾选直接去列表页，算跳过——筛选入口没起作用', () => {
  assert.equal(classify(['tabs', 'list']), 'skipped');
});

test('标签页之后没有后续动作，算跳出', () => {
  assert.equal(classify(['home', 'tabs']), 'bounced');
});

test('以首次进入标签页为起点：之前的勾选不算数', () => {
  assert.equal(classify(['filter', 'tabs', 'list']), 'skipped');
});

test('六成会话跳过：跳过率 0.6，筛选率只有 0.2', () => {
  const paths = [
    ...Array.from({ length: 6 }, () => ['tabs', 'list']),
    ...Array.from({ length: 2 }, () => ['tabs', 'filter', 'list']),
    ...Array.from({ length: 2 }, () => ['tabs']),
  ];
  const s = funnelStats(paths);
  assert.equal(s.entered, 10);
  assert.equal(s.skipped, 6);
  assert.equal(s.usedFilter, 2);
  assert.equal(s.bounced, 2);
  assert.equal(s.skipRate, 0.6);
  assert.equal(s.filterRate, 0.2);
  assert.equal(s.bounceRate, 0.2);
});

test('没进标签页的会话不计入分母', () => {
  const s = funnelStats([['home', 'list'], ['tabs', 'list']]);
  assert.equal(s.entered, 1);
  assert.equal(s.skipRate, 1);
  assert.equal(s.notEntered, 1);
});

test('没有进入样本时比率为零而不是 NaN', () => {
  const s = funnelStats([['home']]);
  assert.equal(s.skipRate, 0);
  assert.equal(s.filterRate, 0);
});

test('跳过率超过容忍线时筛选入口判定失效', () => {
  const paths = [
    ...Array.from({ length: 6 }, () => ['tabs', 'list']),
    ...Array.from({ length: 4 }, () => ['tabs', 'filter', 'list']),
  ];
  const r = filterEntryEffective(paths);
  assert.equal(r.effective, false);
  assert.equal(r.stats.skipRate, 0.6);
});

test('跳过率压到容忍线内时判定有效', () => {
  const paths = [
    ...Array.from({ length: 4 }, () => ['tabs', 'list']),
    ...Array.from({ length: 6 }, () => ['tabs', 'filter', 'list']),
  ];
  assert.equal(filterEntryEffective(paths).effective, true);
});
