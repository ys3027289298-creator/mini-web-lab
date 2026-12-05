
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reason, action, canClear, fits } from '../src/empty.mjs';

test('有错误优先报错误', () => {
  assert.equal(reason({ error: true, hasFilter: true }), 'error');
});
test('有筛选且有总量是筛选导致的空', () => {
  assert.equal(reason({ hasFilter: true, totalAll: 10 }), 'filtered');
});
test('有筛选但总量为零是没数据', () => {
  assert.equal(reason({ hasFilter: true, totalAll: 0 }), 'no_match');
});
test('首次访问', () => {
  assert.equal(reason({ firstVisit: true }), 'first');
});
test('默认空', () => {
  assert.equal(reason({}), 'empty');
});
test('错误给重试', () => {
  assert.equal(action('error').kind, 'retry');
});
test('筛选给清除', () => {
  assert.equal(action('filtered').kind, 'clear');
});
test('首次给创建', () => {
  assert.equal(action('first').kind, 'create');
});
test('未知原因有兜底', () => {
  assert.equal(action('x').kind, 'refresh');
});
test('有筛选且有数据才能清除', () => {
  assert.equal(canClear({ hasFilter: true, totalAll: 5 }), true);
});
test('总量为零不能清除', () => {
  assert.equal(canClear({ hasFilter: true, totalAll: 0 }), false);
});
test('短文案放得下', () => {
  assert.equal(fits('短').ok, true);
});
test('长文案放不下', () => {
  assert.equal(fits('很长'.repeat(50)).ok, false);
});
test('行数计算', () => {
  assert.equal(fits('a'.repeat(50), { width: 280, perChar: 14 }).lines, 3);
});
