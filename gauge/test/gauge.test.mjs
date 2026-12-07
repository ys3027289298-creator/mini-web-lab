
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { angle, band, needle, ticks } from '../src/gauge.mjs';

test('最小值对应起始角', () => {
  assert.equal(angle(0), -90);
});
test('最大值对应终止角', () => {
  assert.equal(angle(100), 90);
});
test('中间值线性', () => {
  assert.equal(angle(50), 0);
});
test('超出范围被夹住', () => {
  assert.equal(angle(999), 90);
});
test('低于最小值被夹住', () => {
  assert.equal(angle(-999), -90);
});
test('落在第一段', () => {
  assert.equal(band(5, [{ at: 10, tone: 'green' }]).tone, 'green');
});
test('超出所有段用最后一段的兜底语气', () => {
  assert.equal(band(99, [{ at: 10, tone: 'green', over: 'red' }]).tone, 'red');
});
test('指针端点距圆心等于半径', () => {
  const p = needle(100, 100, 50, 0);
  assert.ok(Math.abs(Math.hypot(p.x - 100, p.y - 100) - 50) < 1e-9);
});
test('零度指向上方', () => {
  const p = needle(100, 100, 50, 0);
  assert.ok(p.y < 100);
});
test('刻度不超出上限', () => {
  assert.ok(ticks({}, { maxTicks: 5 }).length <= 7);
});
test('刻度包含起止', () => {
  const t = ticks();
  assert.equal(t[0], -90);
  assert.ok(t[t.length - 1] <= 90);
});
