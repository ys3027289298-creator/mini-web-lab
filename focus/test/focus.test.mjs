
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextIndex, trap, restore, focusable } from '../src/focus.mjs';

test('往后一位', () => {
  assert.equal(nextIndex(0, 3), 1);
});
test('末位回绕到首位', () => {
  assert.equal(nextIndex(2, 3), 0);
});
test('不循环时停在末位', () => {
  assert.equal(nextIndex(2, 3, { wrap: false }), 2);
});
test('往前一位', () => {
  assert.equal(nextIndex(1, 3, { backward: true }), 0);
});
test('首位往前回绕到末位', () => {
  assert.equal(nextIndex(0, 3, { backward: true }), 2);
});
test('空列表返回 -1', () => {
  assert.equal(nextIndex(0, 0), -1);
});
test('非 Tab 键不处理', () => {
  assert.equal(trap('Enter', 'a', [{ id: 'a' }]).focus, null);
});
test('跳过禁用项', () => {
  const r = trap('Tab', 'a', [{ id: 'a' }, { id: 'b', disabled: true }, { id: 'c' }]);
  assert.equal(r.focus, 'c');
});
test('全禁用时不聚焦', () => {
  assert.equal(trap('Tab', 'a', [{ id: 'a', disabled: true }]).focus, null);
});
test('当前项不在列表则聚焦第一个', () => {
  assert.equal(trap('Tab', 'z', [{ id: 'a' }]).focus, 'a');
});
test('恢复焦点到打开者', () => {
  assert.equal(restore('btn', 'dialog').target, 'btn');
});
test('无打开者无法恢复', () => {
  assert.equal(restore(null, 'x').reason, 'no_opener');
});
test('已在原处不用恢复', () => {
  assert.equal(restore('a', 'a').reason, 'already_there');
});
test('禁用元素不可聚焦', () => {
  assert.equal(focusable({ disabled: true }).reason, 'disabled');
});
test('隐藏元素不可聚焦', () => {
  assert.equal(focusable({ hidden: true }).reason, 'hidden');
});
test('负 tabindex 不可聚焦', () => {
  assert.equal(focusable({ tabIndex: -1 }).reason, 'negative_tabindex');
});
test('正常元素可聚焦', () => {
  assert.equal(focusable({}).ok, true);
});
