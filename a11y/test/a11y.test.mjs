
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tabbable, nextFocus, ariaIssues, trapFocus } from '../src/a11y.mjs';

const list = [
  { id: 'a', tabIndex: 0, order: 1 },
  { id: 'b', tabIndex: 0, order: 2 },
  { id: 'c', tabIndex: 0, order: 3 },
];

test('过滤 disabled', () => {
  const r = tabbable([{ id: 'x', tabIndex: 0, order: 0, disabled: true }]);
  assert.equal(r.length, 0);
});
test('过滤 tabIndex 为负', () => {
  assert.equal(tabbable([{ id: 'x', tabIndex: -1, order: 0 }]).length, 0);
});
test('过滤不可见', () => {
  assert.equal(tabbable([{ id: 'x', tabIndex: 0, order: 0, visible: false }]).length, 0);
});
test('按 tabIndex 排序', () => {
  const r = tabbable([
    { id: 'b', tabIndex: 2, order: 1 },
    { id: 'a', tabIndex: 1, order: 2 },
  ]);
  assert.deepEqual(r.map((x) => x.id), ['a', 'b']);
});
test('同 tabIndex 按 DOM 顺序', () => {
  const r = tabbable([
    { id: 'b', tabIndex: 0, order: 2 },
    { id: 'a', tabIndex: 0, order: 1 },
  ]);
  assert.deepEqual(r.map((x) => x.id), ['a', 'b']);
});

test('Tab 前进', () => {
  assert.equal(nextFocus(list, 'a').id, 'b');
});
test('Shift+Tab 后退', () => {
  assert.equal(nextFocus(list, 'b', true).id, 'a');
});
test('末尾回绕到开头', () => {
  assert.equal(nextFocus(list, 'c').id, 'a');
});
test('开头回绕到末尾', () => {
  assert.equal(nextFocus(list, 'a', true).id, 'c');
});
test('不循环时返回 null', () => {
  assert.equal(nextFocus(list, 'c', false, { wrap: false }), null);
});
test('空列表返回 null', () => {
  assert.equal(nextFocus([], 'a'), null);
});

test('checkbox 缺 aria-checked 报错', () => {
  assert.deepEqual(ariaIssues({ role: 'checkbox', attrs: {} }), ['aria-checked']);
});
test('属性齐全不报', () => {
  assert.deepEqual(ariaIssues({ role: 'checkbox', attrs: { 'aria-checked': false } }), []);
});
test('未知角色不报', () => {
  assert.deepEqual(ariaIssues({ role: 'div', attrs: {} }), []);
});
test('焦点陷阱回绕', () => {
  assert.equal(trapFocus(list, 'c').id, 'a');
});
