
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enqueue, duration, order } from '../src/snackbar.mjs';

test('新消息入队', () => {
  assert.equal(enqueue([], { text: 'a' }).queue.length, 1);
});
test('相同内容合并', () => {
  assert.equal(enqueue([{ text: 'a' }], { text: 'a' }).merged, true);
});
test('超过上限淘汰最旧', () => {
  assert.equal(enqueue([{ text: 'a' }, { text: 'b' }], { text: 'c' }, 2).queue.length, 2);
});
test('最短时长', () => {
  assert.equal(duration('a'), 1500);
});
test('最长时长', () => {
  assert.equal(duration('a'.repeat(100)), 3000);
});
test('中等长度按字数算', () => {
  assert.equal(duration('a'.repeat(20)), 1600);
});
test('错误排最前', () => {
  assert.equal(order([{ level: 'info' }, { level: 'error' }])[0].level, 'error');
});
test('警告在信息前', () => {
  assert.equal(order([{ level: 'info' }, { level: 'warn' }])[0].level, 'warn');
});
