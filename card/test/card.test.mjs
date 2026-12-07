
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ratio, skeletonState, clamp, actions } from '../src/card.mjs';

test('十六比九的高度', () => {
  assert.equal(ratio({ width: 320 }).height, 180);
});
test('自定义比例', () => {
  assert.equal(ratio({ width: 100 }, { ratio: 2 }).height, 50);
});
test('加载中显示骨架', () => {
  assert.equal(skeletonState(true, 200).show, true);
});
test('加载完隐藏骨架', () => {
  assert.equal(skeletonState(false, 200).show, false);
});
test('内容不足不截断', () => {
  assert.equal(clamp([1, 2]).truncated, false);
});
test('超过行数截断', () => {
  assert.equal(clamp([1, 2, 3, 4]).truncated, true);
});
test('隐藏的行数', () => {
  assert.equal(clamp([1, 2, 3, 4, 5]).hidden, 2);
});
test('操作少时全内联', () => {
  assert.equal(actions([1, 2]).more.length, 0);
});
test('操作多时收进更多', () => {
  assert.ok(actions([1, 2, 3, 4, 5]).more.length > 0);
});
test('内联加更多等于总数', () => {
  const r = actions([1, 2, 3, 4, 5]);
  assert.equal(r.inline.length + r.more.length, 5);
});
