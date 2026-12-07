
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { invariant, back, submit, resync } from '../src/progress.mjs';

test('两边一致时对齐', () => {
  assert.equal(invariant({ displayed: 2, stored: 2 }).aligned, true);
});
test('前端退一步服务端没退则错位', () => {
  const r = invariant({ displayed: 1, stored: 2 });
  assert.equal(r.aligned, false);
  assert.equal(r.skew, -1);
});
test('回退同时写入服务端进度', () => {
  assert.deepEqual(back({ displayed: 3, stored: 3 }, 1).write, { step: 1 });
});
test('回退后两边都退到同一步', () => {
  const r = back({ displayed: 3, stored: 3 }, 1);
  assert.equal(r.displayed, 1);
  assert.equal(r.stored, 1);
});
test('回退越界被拒且不产生写入', () => {
  const r = back({ displayed: 2, stored: 2 }, 2);
  assert.equal(r.ok, false);
  assert.equal(r.write, null);
});
test('回退到负数或非整数被拒', () => {
  assert.equal(back({ displayed: 2, stored: 2 }, -1).ok, false);
  assert.equal(back({ displayed: 2, stored: 2 }, 1.5).ok, false);
});
test('对齐时提交按当前步骤收', () => {
  assert.equal(submit({ displayed: 2, stored: 2 }, { a: 1 }).record.step, 2);
});
test('错位时提交被拒', () => {
  const r = submit({ displayed: 1, stored: 2 });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'skew');
  assert.equal(r.expectedStep, 2);
});
test('错位时不产生记录', () => {
  assert.equal(submit({ displayed: 1, stored: 2 }).record, null);
});
test('重新对齐以服务端为准', () => {
  const r = resync(2, 1);
  assert.equal(r.displayed, 2);
  assert.equal(r.changed, true);
});
test('已对齐时重新对齐不算改动', () => {
  assert.equal(resync(2, 2).changed, false);
});
