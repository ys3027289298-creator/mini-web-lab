
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rows, trust, swap } from '../src/shimmer.mjs';

test('按高度算行数', () => {
  assert.equal(rows(200, 50), 4);
});
test('不足最少行', () => {
  assert.equal(rows(50, 50), 3);
});
test('高度为零也给最少行', () => {
  assert.equal(rows(0, 50), 3);
});
test('估算接近可信', () => {
  assert.equal(trust(100, 110).ok, true);
});
test('估算差太远不可信', () => {
  assert.equal(trust(100, 200).ok, false);
});
test('没有实际值不可信', () => {
  assert.equal(trust(100, 0).reason, 'no_actual');
});
test('未加载显示骨架', () => {
  assert.equal(swap(false, false).phase, 'shimmer');
});
test('已加载未绘制保持', () => {
  assert.equal(swap(true, false).phase, 'holding');
});
test('已加载已绘制显示内容', () => {
  assert.equal(swap(true, true).phase, 'content');
});
