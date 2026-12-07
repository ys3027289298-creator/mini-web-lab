
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { snap, clampRange, position, fromPixels } from '../src/slider.mjs';

test('对齐到步进', () => {
  assert.equal(snap(53, { step: 10 }), 50);
});
test('不需要对齐时原值', () => {
  assert.equal(snap(53), 53);
});
test('超出上限夹住', () => {
  assert.equal(snap(999), 100);
});
test('超出下限夹住', () => {
  assert.equal(snap(-999), 0);
});
test('小数步进不失真', () => {
  assert.equal(snap(0.3, { step: 0.1 }), 0.3);
});
test('低手柄不越过高手柄', () => {
  assert.equal(clampRange([80, 50], 'low')[0], 50);
});
test('高手柄不越过低手柄', () => {
  assert.equal(clampRange([80, 50], 'high')[1], 80);
});
test('起点位置为零', () => {
  assert.equal(position(0, {}, 300, 20), 0);
});
test('终点位置扣掉手柄', () => {
  assert.equal(position(100, {}, 300, 20), 280);
});
test('像素反算为值', () => {
  assert.ok(fromPixels(150, {}) > 0);
});
test('左边界反算为最小值', () => {
  assert.equal(fromPixels(0, {}), 0);
});
test('右边界反算为最大值', () => {
  assert.equal(fromPixels(999, {}), 100);
});
