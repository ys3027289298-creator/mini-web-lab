
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { direction, atBottom, canRestore, createThrottle } from '../src/scroll.mjs';

test('向下', () => {
  assert.equal(direction(10, 20), 'down');
});
test('向上', () => {
  assert.equal(direction(20, 10), 'up');
});
test('不动', () => {
  assert.equal(direction(10, 10), 'none');
});
test('阈值内视为不动', () => {
  assert.equal(direction(10, 12, { threshold: 5 }), 'none');
});
test('到底', () => {
  assert.equal(atBottom({ scrollTop: 900, clientHeight: 100, scrollHeight: 1000 }), true);
});
test('未到底', () => {
  assert.equal(atBottom({ scrollTop: 800, clientHeight: 100, scrollHeight: 1000 }), false);
});
test('余量内算到底', () => {
  assert.equal(atBottom({ scrollTop: 899, clientHeight: 100, scrollHeight: 1000 }), true);
});
test('内容够高可恢复', () => {
  assert.equal(canRestore(500, 600), true);
});
test('内容不够不可恢复', () => {
  assert.equal(canRestore(700, 600), false);
});
test('节流首次立即执行', () => {
  let t = 0;
  const calls = [];
  const th = createThrottle((v) => calls.push(v), { waitMs: 100, now: () => t });
  assert.equal(th.call(1), 'called');
  assert.deepEqual(calls, [1]);
});
test('间隔内排队', () => {
  let t = 0;
  const calls = [];
  const th = createThrottle((v) => calls.push(v), { waitMs: 100, now: () => t });
  th.call(1);
  t = 10;
  assert.equal(th.call(2), 'queued');
  assert.equal(calls.length, 1);
});
test('flush 执行排队的', () => {
  let t = 0;
  const calls = [];
  const th = createThrottle((v) => calls.push(v), { waitMs: 100, now: () => t });
  th.call(1); t = 10; th.call(2);
  assert.equal(th.flush(), true);
  assert.deepEqual(calls, [1, 2]);
});
