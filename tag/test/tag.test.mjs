
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { add, remove, color, overflow } from '../src/tag.mjs';

test('新增标签', () => {
  assert.equal(add([], { text: 'a' }).ok, true);
});
test('重复标签被拒', () => {
  assert.equal(add([{ text: 'a' }], { text: 'a' }).reason, 'exists');
});
test('超上限被拒', () => {
  assert.equal(add([{ text: 'a' }], { text: 'b' }, { max: 1 }).reason, 'full');
});
test('删除成功', () => {
  assert.equal(remove([{ text: 'a' }], 'a').ok, true);
});
test('删除不存在返回 false', () => {
  assert.equal(remove([{ text: 'a' }], 'b').ok, false);
});
test('颜色稳定', () => {
  assert.equal(color('abc'), color('abc'));
});
test('不同标签可能不同色', () => {
  assert.notEqual(color('a'), color('bb'));
});
test('颜色来自调色板', () => {
  assert.ok(['blue', 'green', 'orange', 'purple', 'red'].includes(color('x')));
});
test('不溢出时全部显示', () => {
  assert.equal(overflow([1, 2], 5).rest, 0);
});
test('溢出时给出剩余数量', () => {
  assert.equal(overflow([1, 2, 3, 4], 2).rest, 2);
});
test('溢出时只显示前几个', () => {
  assert.deepEqual(overflow([1, 2, 3, 4], 2).shown, [1, 2]);
});
