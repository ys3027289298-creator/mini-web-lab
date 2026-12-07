
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slice, shouldLoad, window, state } from '../src/list.mjs';

const items = Array.from({ length: 25 }, (_, i) => i);
test('第一页取前若干条', () => {
  assert.deepEqual(slice(items, 1, 10).items, items.slice(0, 10));
});
test('总数正确', () => {
  assert.equal(slice(items, 1, 10).total, 25);
});
test('还有更多', () => {
  assert.equal(slice(items, 1, 10).hasMore, true);
});
test('最后一页没有更多', () => {
  assert.equal(slice(items, 3, 10).hasMore, false);
});
test('接近底部要加载', () => {
  assert.equal(shouldLoad(900, 200, 1000, { offset: 200 }).load, true);
});
test('远离底部不加载', () => {
  assert.equal(shouldLoad(0, 200, 1000, { offset: 200 }).load, false);
});
test('窗口起点有缓冲', () => {
  assert.equal(window(items, 200, 50, 300, { buffer: 2 }).start, 2);
});
test('窗口不越界', () => {
  assert.equal(window(items, 0, 50, 300).start, 0);
});
test('加载中优先', () => {
  assert.equal(state({ loading: true, count: 0 }), 'loading');
});
test('错误优先于空', () => {
  assert.equal(state({ loading: false, count: 0, error: 'x' }), 'error');
});
test('无数据为空态', () => {
  assert.equal(state({ loading: false, count: 0 }), 'empty');
});
test('有数据为就绪', () => {
  assert.equal(state({ loading: false, count: 3 }), 'ready');
});
