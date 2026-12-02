
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exceedsThreshold, insertIndex, reorder, autoScrollSpeed } from '../src/drag.mjs';

test('移动超过阈值才算拖拽', () => {
  assert.equal(exceedsThreshold({ x: 0, y: 0 }, { x: 10, y: 0 }), true);
});
test('小移动不算拖拽', () => {
  assert.equal(exceedsThreshold({ x: 0, y: 0 }, { x: 1, y: 1 }), false);
});
test('阈值可调', () => {
  assert.equal(exceedsThreshold({ x: 0, y: 0 }, { x: 3, y: 0 }, { threshold: 2 }), true);
});

test('插入位置按高度算', () => {
  assert.equal(insertIndex([1, 2, 3], 55, { itemHeight: 20 }), 2);
});
test('超出底部夹到末尾', () => {
  assert.equal(insertIndex([1, 2, 3], 999, { itemHeight: 20 }), 3);
});
test('负数夹到 0', () => {
  assert.equal(insertIndex([1, 2], -5, { itemHeight: 20 }), 0);
});
test('空列表为 0', () => {
  assert.equal(insertIndex([], 10, { itemHeight: 20 }), 0);
});

test('向后移动', () => {
  assert.deepEqual(reorder(['a', 'b', 'c'], 0, 3), ['b', 'c', 'a']);
});
test('向前移动', () => {
  assert.deepEqual(reorder(['a', 'b', 'c'], 2, 0), ['c', 'a', 'b']);
});
test('越界原样返回', () => {
  assert.deepEqual(reorder(['a'], 5, 0), ['a']);
});

test('顶部边缘向上滚', () => {
  assert.ok(autoScrollSpeed(10, { h: 500 }) < 0);
});
test('底部边缘向下滚', () => {
  assert.ok(autoScrollSpeed(490, { h: 500 }) > 0);
});
test('中间不滚', () => {
  assert.equal(autoScrollSpeed(250, { h: 500 }), 0);
});
