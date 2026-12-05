
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { percentile, summarize, checkBudget } from '../src/perf.mjs';

test('p50', () => {
  assert.equal(percentile([1, 2, 3, 4, 5], 50), 3);
});
test('p95 落高位', () => {
  assert.equal(percentile([1, 2, 3, 4, 100], 95), 100);
});
test('空数组返回 null', () => {
  assert.equal(percentile([], 50), null);
});
test('非法分位抛错', () => {
  assert.throws(() => percentile([1], 101), RangeError);
});
test('统计汇总', () => {
  const s = summarize([10, 20, 30]);
  assert.equal(s.count, 3);
  assert.equal(s.worst, 30);
});
test('空样本汇总安全', () => {
  assert.deepEqual(summarize([]), { count: 0, p50: null, p75: null, p95: null, worst: null });
});
test('预算通过', () => {
  const r = checkBudget({ fcp: 1000, lcp: 2000 });
  assert.equal(r.ok, true);
});
test('预算超限列出指标', () => {
  const r = checkBudget({ fcp: 3000 });
  assert.equal(r.ok, false);
  assert.equal(r.fails[0].metric, 'fcp');
});
test('缺失指标不判超限', () => {
  assert.equal(checkBudget({}).ok, true);
});
