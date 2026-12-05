
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCache, round, createDebounce, batchReads, mismatch } from '../src/measure.mjs';

test('首次读不命中', () => {
  const c = createCache();
  assert.equal(c.get('a', 10).cached, false);
});
test('TTL 内命中', () => {
  let t = 0;
  const c = createCache({ now: () => t });
  c.get('a', 10);
  t = 50;
  assert.equal(c.get('a', 99).value, 10);
});
test('超过 TTL 重新读', () => {
  let t = 0;
  const c = createCache({ now: () => t, ttlMs: 10 });
  c.get('a', 10);
  t = 100;
  assert.equal(c.get('a', 99).value, 99);
});
test('失效后重新读', () => {
  const c = createCache();
  c.get('a', 10);
  c.invalidate('a');
  assert.equal(c.get('a', 20).value, 20);
});
test('清空全部', () => {
  const c = createCache();
  c.get('a', 1); c.get('b', 2);
  c.invalidate();
  assert.equal(c.size, 0);
});
test('整数像素原样', () => {
  assert.equal(round(10), 10);
});
test('二倍屏取半像素', () => {
  assert.equal(round(10.3, 2), 10.5);
});
test('一倍屏取整', () => {
  assert.equal(round(10.6, 1), 11);
});
test('非法像素比回退普通取整', () => {
  assert.equal(round(10.6, 0), 11);
});
test('首次防抖立即执行', () => {
  let t = 0;
  const d = createDebounce({ now: () => t });
  assert.equal(d(0).run, true);
});
test('间隔内不执行', () => {
  let t = 0;
  const d = createDebounce({ now: () => t });
  d(0);
  assert.equal(d(10).run, false);
});
test('批量读返回全部结果', () => {
  const r = batchReads({ w: () => 100, h: () => 200 });
  assert.deepEqual(r, { w: 100, h: 200 });
});
test('偏差在容差内', () => {
  assert.equal(mismatch(100, 100.5).ok, true);
});
test('偏差超容差', () => {
  assert.equal(mismatch(100, 105).ok, false);
});
