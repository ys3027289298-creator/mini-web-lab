
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { visibleRange, totalHeight, estimateOffset, adjustScrollForInsert } from '../src/virtual.mjs';

test('顶部可见范围', () => {
  const r = visibleRange({ scrollTop: 0, viewportH: 100, rowH: 20, total: 100 });
  assert.equal(r.start, 0);
  assert.ok(r.end >= 5);
});
test('滚动后起点变化', () => {
  const r = visibleRange({ scrollTop: 200, viewportH: 100, rowH: 20, total: 100 });
  assert.equal(r.start, 8);
});
test('末尾不超出总数', () => {
  const r = visibleRange({ scrollTop: 1900, viewportH: 100, rowH: 20, total: 100 });
  assert.equal(r.end, 100);
});
test('偏移等于起点乘行高', () => {
  const r = visibleRange({ scrollTop: 200, viewportH: 100, rowH: 20, total: 100 });
  assert.equal(r.offset, r.start * 20);
});
test('非法参数返回空范围', () => {
  assert.deepEqual(visibleRange({ scrollTop: 0, viewportH: 100, rowH: 0, total: 10 }), { start: 0, end: 0, offset: 0 });
});

test('总高度', () => {
  assert.equal(totalHeight(100, 20), 2000);
});
test('零行总高度为 0', () => {
  assert.equal(totalHeight(0, 20), 0);
});

test('按实测高度累计', () => {
  assert.equal(estimateOffset(3, [10, 20], 5), 35);
});
test('缺失高度用兜底', () => {
  assert.equal(estimateOffset(2, [], 15), 30);
});

test('插入在可视区上方要补偿', () => {
  assert.equal(adjustScrollForInsert(100, 0, 20, 1), 120);
});
test('插入在可视区下方不补偿', () => {
  assert.equal(adjustScrollForInsert(100, 10, 20, 1), 100);
});
