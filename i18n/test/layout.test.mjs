
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { percentile, density, planWidths, chooseLayout, chooseFallback } from '../src/layout.mjs';

test('P95 最近秩：20 个样本取第 19 个，允许 5% 溢出', () => {
  const samples = Array.from({ length: 20 }, (_, i) => i + 1);
  assert.equal(percentile(samples, 0.95), 19);
  assert.equal(percentile([7], 0.95), 7);
});

test('planWidths 容忍度 5% 等价取 P95', () => {
  const dist = { en: [10, 12, 15, 11, 13, 14, 10, 12, 16, 11] };
  assert.deepEqual(planWidths(dist), { en: percentile(dist.en, 0.95) });
  assert.equal(planWidths(dist).en, 16);
});

test('密度 = 文字宽 / 按钮宽', () => {
  assert.equal(density(100, 140), 100 / 140);
  assert.throws(() => density(10, 0), /按钮宽度须为正/);
});

test('固定宽度按最长语言取，密度均达标时选 fixed', () => {
  const dist = {
    en: [10, 18],
    de: [14, 28],
  };
  const r = chooseLayout({ dist });
  assert.equal(r.strategy, 'fixed');
  assert.equal(r.fixed.buttonWidth, 28);
  assert.equal(r.densities.en, 18 / 28);
  assert.equal(r.densities.de, 1);
  assert.equal(r.worst.lang, 'en');
});

test('padding 计入按钮总宽，文字占比随之下降', () => {
  const r = chooseLayout({ dist: { en: [10, 14], de: [14, 28] }, padding: 16 });
  assert.equal(r.fixed.buttonWidth, 44);
  assert.equal(r.densities.en, 14 / 44);
  assert.equal(r.adaptive.en, 30);
});

test('最短语言密度低于 0.6 临界值时转自适应', () => {
  const r = chooseLayout({ dist: { en: [10, 12], de: [20, 24] } });
  assert.equal(r.strategy, 'adaptive');
  assert.equal(r.worst.lang, 'en');
  assert.equal(r.densities.en, 0.5);
  assert.deepEqual(r.adaptive, { en: 12, de: 24 });
});

test('密度恰好 0.6 不算违规，仍用固定宽度', () => {
  const r = chooseLayout({ dist: { en: [12], de: [20] } });
  assert.equal(r.strategy, 'fixed');
  assert.equal(r.densities.en, 0.6);
});

test('兜底：省略号 2 个可感知错误/次，换行 1 个/次，事件相等选换行', () => {
  const r = chooseFallback({ ellipsis: { events: 100 }, wrap: { events: 100 } });
  assert.deepEqual(r.errors, { ellipsis: 200, wrap: 100 });
  assert.equal(r.pick, 'wrap');
});

test('换行跳动面足够大时，省略号反超', () => {
  const r = chooseFallback({ ellipsis: { events: 60 }, wrap: { events: 150 } });
  assert.deepEqual(r.errors, { ellipsis: 120, wrap: 150 });
  assert.equal(r.pick, 'ellipsis');
});

test('恢复成本与跳动成本可按产品口径覆盖', () => {
  const r = chooseFallback({
    ellipsis: { events: 10, recoveryCost: 2 },
    wrap: { events: 10, shiftCost: 4 },
  });
  assert.deepEqual(r.errors, { ellipsis: 30, wrap: 40 });
  assert.equal(r.pick, 'ellipsis');
});

test('空分布和非法分位直接报错', () => {
  assert.throws(() => chooseLayout({ dist: {} }), /dist 不能为空/);
  assert.throws(() => percentile([], 0.95), /非空样本/);
  assert.throws(() => percentile([1, 2], 0), /\(0, 1\]/);
});
