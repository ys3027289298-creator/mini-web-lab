
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { state, canGo, applySkip, isComplete } from '../src/stepper.mjs';

const steps = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
test('已完成的标记 done', () => {
  assert.equal(state(steps, 1)[0].status, 'done');
});
test('当前步骤标记 active', () => {
  assert.equal(state(steps, 1)[1].status, 'active');
});
test('未到达标记 todo', () => {
  assert.equal(state(steps, 1)[2].status, 'todo');
});
test('可以回到已完成的步骤', () => {
  assert.equal(canGo(0, 2).ok, true);
});
test('不能跳到未到达的步骤', () => {
  assert.equal(canGo(3, 1).ok, false);
});
test('越界为负被拒', () => {
  assert.equal(canGo(-1, 1).ok, false);
});
test('允许跳步时可通过', () => {
  assert.equal(canGo(3, 1, { allowSkip: true }).ok, true);
});
test('跳过的步骤标记 skipped', () => {
  assert.equal(applySkip(state(steps, 2), ['b'])[1].status, 'skipped');
});
test('全部完成后算走完', () => {
  assert.equal(isComplete([{ status: 'done' }, { status: 'skipped' }]), true);
});
test('还有未完成的不算走完', () => {
  assert.equal(isComplete([{ status: 'done' }, { status: 'todo' }]), false);
});
