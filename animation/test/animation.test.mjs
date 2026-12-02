
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { easing, tween, timeline, respectReducedMotion, framesNeeded } from '../src/animation.mjs';

test('linear 中点', () => {
  assert.equal(tween(0, 100, 0.5), 50);
});
test('easeIn 慢起', () => {
  assert.ok(tween(0, 100, 0.5, 'easeIn') < 50);
});
test('easeOut 快起', () => {
  assert.ok(tween(0, 100, 0.5, 'easeOut') > 50);
});
test('起点和终点准', () => {
  assert.equal(tween(10, 20, 0), 10);
  assert.equal(tween(10, 20, 1), 20);
});
test('进度越界被夹', () => {
  assert.equal(tween(0, 100, 2), 100);
  assert.equal(tween(0, 100, -1), 0);
});
test('未知缓动退回 linear', () => {
  assert.equal(tween(0, 100, 0.5, 'nope'), 50);
});
test('缓动值域在 0..1', () => {
  for (const k of Object.keys(easing)) {
    assert.ok(Math.abs(easing[k](1) - 1) < 1e-9, k);
    assert.ok(Math.abs(easing[k](0)) < 1e-9, k);
  }
});

test('时间轴中点', () => {
  assert.equal(timeline({ start: 0, duration: 100, now: 50 }), 0.5);
});
test('未开始为 0', () => {
  assert.equal(timeline({ start: 100, duration: 100, now: 50 }), 0);
});
test('已结束为 1', () => {
  assert.equal(timeline({ start: 0, duration: 100, now: 200 }), 1);
});
test('零时长直接完成', () => {
  assert.equal(timeline({ start: 0, duration: 0, now: 0 }), 1);
});

test('减少动效时长为 0', () => {
  assert.equal(respectReducedMotion(true, 300), 0);
});
test('不减少时保留时长', () => {
  assert.equal(respectReducedMotion(false, 300), 300);
});

test('一秒六十帧', () => {
  assert.equal(framesNeeded(1000), 60);
});
test('半秒三十帧', () => {
  assert.equal(framesNeeded(500), 30);
});
test('非法参数返回 -1', () => {
  assert.equal(framesNeeded(-1), -1);
});
