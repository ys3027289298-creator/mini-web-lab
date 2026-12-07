
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { open, close, focus, masks } from '../src/dialog.mjs';

test('首次打开入栈', () => {
  assert.equal(open([], 'a').stack.length, 1);
});
test('重复打开不入栈', () => {
  assert.equal(open([{ id: 'a' }], 'a').dup, true);
});
test('只能关最上层', () => {
  assert.equal(close([{ id: 'a' }, { id: 'b' }], 'a').reason, 'not_top');
});
test('关最上层成功', () => {
  assert.equal(close([{ id: 'a' }], 'a').ok, true);
});
test('空栈关闭失败', () => {
  assert.equal(close([], 'a').ok, false);
});
test('有对话框时焦点在对话框', () => {
  assert.equal(focus([{ id: 'a' }], 'btn').at, 'dialog');
});
test('无对话框时焦点回触发点', () => {
  assert.equal(focus([], 'btn').at, 'btn');
});
test('只有最上层有遮罩', () => {
  const r = masks([{ id: 'a' }, { id: 'b' }]);
  assert.equal(r[0].mask, false);
  assert.equal(r[1].mask, true);
});
