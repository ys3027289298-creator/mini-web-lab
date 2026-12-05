
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { targetIndex, moveAcross, placeholder, clampIndex } from '../src/sortable.mjs';

const items = ['a', 'b', 'c', 'd'];
test('向前插到指定位置', () => {
  assert.equal(targetIndex(items, 2, 0).index, 0);
});
test('向后插时索引左移', () => {
  assert.equal(targetIndex(items, 0, 3).index, 2);
});
test('原地不动', () => {
  assert.equal(targetIndex(items, 1, 1).changed, false);
});
test('越界不变', () => {
  assert.equal(targetIndex(items, 0, 9).reason, 'out_of_range');
});
test('跨列移动从源删除', () => {
  const r = moveAcross(['a', 'b'], ['c'], 0, 1);
  assert.deepEqual(r.source, ['b']);
});
test('跨列移动插入目标', () => {
  const r = moveAcross(['a', 'b'], ['c'], 0, 1);
  assert.deepEqual(r.target, ['c', 'a']);
});
test('源索引非法被拒', () => {
  assert.equal(moveAcross([], ['c'], 0, 0).reason, 'bad_source');
});
test('占位符插入到指定位置', () => {
  const r = placeholder(['a', 'b'], 1, 10);
  assert.equal(r[1].placeholder, true);
});
test('占位后长度加一', () => {
  assert.equal(placeholder(['a'], 0, 5).length, 2);
});
test('索引上限夹住', () => {
  assert.equal(clampIndex(99, 3), 2);
});
test('索引下限夹住', () => {
  assert.equal(clampIndex(-5, 3), 0);
});
test('空列表安全', () => {
  assert.equal(clampIndex(5, 0), 0);
});
