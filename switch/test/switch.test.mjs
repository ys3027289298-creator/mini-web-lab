
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toggle, resolve, keyAction, needsConfirm } from '../src/switch.mjs';

test('正常切换', () => {
  assert.equal(toggle({ value: false }).value, true);
});
test('再切回来', () => {
  assert.equal(toggle({ value: true }).value, false);
});
test('禁用时不切', () => {
  assert.equal(toggle({ value: false }, { disabled: true }).changed, false);
});
test('加载中不切', () => {
  assert.equal(toggle({ value: false }, { loading: true }).reason, 'loading');
});
test('受控值由外部给', () => {
  assert.equal(resolve({ value: true }).value, true);
});
test('受控标记', () => {
  assert.equal(resolve({ value: true }).controlled, true);
});
test('非受控用默认值', () => {
  assert.equal(resolve({ defaultValue: true }).value, true);
});
test('都没有默认关', () => {
  assert.equal(resolve({}).value, false);
});
test('空格可切换', () => {
  assert.equal(keyAction(' ').toggle, true);
});
test('回车可切换', () => {
  assert.equal(keyAction('Enter').toggle, true);
});
test('方向键不切换', () => {
  assert.equal(keyAction('ArrowUp').toggle, false);
});
test('危险开关需要确认', () => {
  assert.equal(needsConfirm('删除全部数据', { dangerous: ['删除全部数据'] }).confirm, true);
});
test('普通开关不确认', () => {
  assert.equal(needsConfirm('通知').confirm, false);
});
