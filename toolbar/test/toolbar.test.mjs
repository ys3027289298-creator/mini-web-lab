
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layout, groups, render, next } from '../src/toolbar.mjs';

const items = Array.from({ length: 6 }, (_, i) => ({ id: i }));
test('空间够时全部可见', () => {
  assert.equal(layout(items, 1000).needMore, false);
});
test('空间不够时折叠', () => {
  assert.equal(layout(items, 300).needMore, true);
});
test('折叠后溢出项不为空', () => {
  assert.ok(layout(items, 300).overflow.length > 0);
});
test('可见加溢出等于总数', () => {
  const r = layout(items, 300);
  assert.equal(r.visible.length + r.overflow.length, items.length);
});
test('按组切分', () => {
  const r = groups([{ id: 1, group: 'a' }, { id: 2, group: 'a' }, { id: 3, group: 'b' }]);
  assert.equal(r.length, 2);
});
test('同组归到一起', () => {
  const r = groups([{ id: 1, group: 'a' }, { id: 2, group: 'a' }]);
  assert.equal(r[0].items.length, 2);
});
test('禁用项标记禁用', () => {
  assert.equal(render([{ disabled: true }])[0].disabled, true);
});
test('禁用项不参与 Tab', () => {
  assert.equal(render([{ disabled: true }])[0].tabIndex, -1);
});
test('方向键跳到下一项', () => {
  assert.equal(next([{ id: 0 }, { id: 1 }], 0, 1), 1);
});
test('跳过禁用项', () => {
  assert.equal(next([{ id: 0 }, { id: 1, disabled: true }, { id: 2 }], 0, 1), 2);
});
test('全禁用返回负一', () => {
  assert.equal(next([{ disabled: true }], 0, 1), -1);
});
