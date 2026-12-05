
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { step, swipe, preload } from '../src/carousel.mjs';

test('向后一步', () => {
  assert.equal(step(0, 3, 1), 1);
});
test('末尾循环到开头', () => {
  assert.equal(step(2, 3, 1), 0);
});
test('开头循环到末尾', () => {
  assert.equal(step(0, 3, -1), 2);
});
test('不循环时夹在末尾', () => {
  assert.equal(step(2, 3, 1, { loop: false }), 2);
});
test('不循环时夹在开头', () => {
  assert.equal(step(0, 3, -1, { loop: false }), 0);
});
test('零项安全', () => {
  assert.equal(step(0, 0, 1), 0);
});
test('位移不足不切换', () => {
  assert.equal(swipe(10, { threshold: 50 }).changed, false);
});
test('左滑前进', () => {
  assert.equal(swipe(-100, { total: 3, current: 0 }).index, 1);
});
test('右滑后退', () => {
  assert.equal(swipe(100, { total: 3, current: 1 }).index, 0);
});
test('预加载当前与相邻', () => {
  assert.deepEqual(preload(0, 3).sort(), [0, 1, 2]);
});
test('预加载循环取模', () => {
  assert.deepEqual(preload(0, 5, { radius: 1 }).sort(), [0, 1, 4]);
});
