
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ratio, createObserver, dwell, shouldPause } from '../src/intersect.mjs';

const vp = { width: 800, height: 600 };
test('完全可见比例为一', () => {
  assert.equal(ratio({ x: 0, y: 0, width: 100, height: 100 }, vp), 1);
});
test('一半在外比例减半', () => {
  assert.equal(ratio({ x: 750, y: 0, width: 100, height: 100 }, vp), 0.5);
});
test('完全在外为零', () => {
  assert.equal(ratio({ x: 900, y: 0, width: 100, height: 100 }, vp), 0);
});
test('零面积为零', () => {
  assert.equal(ratio({ x: 0, y: 0, width: 0, height: 0 }, vp), 0);
});
test('达到阈值上报', () => {
  const o = createObserver();
  assert.equal(o.update('a', 0.6).report, true);
});
test('不足阈值不上报', () => {
  const o = createObserver();
  assert.equal(o.update('a', 0.3).reason, 'below');
});
test('重复进入不重复上报', () => {
  const o = createObserver();
  o.update('a', 0.9);
  assert.equal(o.update('a', 0.9).reason, 'already');
});
test('重置后可再上报', () => {
  const o = createObserver();
  o.update('a', 0.9);
  o.reset('a');
  assert.equal(o.update('a', 0.9).report, true);
});
test('上报计数', () => {
  const o = createObserver();
  o.update('a', 0.9); o.update('b', 0.9);
  assert.equal(o.count, 2);
});
test('停留够久算看过', () => {
  assert.equal(dwell(1500).counted, true);
});
test('划过不算', () => {
  assert.equal(dwell(200).counted, false);
});
test('完全不可见要暂停', () => {
  assert.equal(shouldPause(0), true);
});
test('可见时不停', () => {
  assert.equal(shouldPause(0.5), false);
});
