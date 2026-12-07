
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { should, delay, avoid, aria } from '../src/hint.mjs';

test('禁用时不显示', () => {
  assert.equal(should('hover', { disabled: true }).reason, 'disabled');
});
test('触屏环境悬停不显示', () => {
  assert.equal(should('hover', { touch: true }).reason, 'touch');
});
test('可聚焦时焦点显示', () => {
  assert.equal(should('focus', { focusable: true }).show, true);
});
test('不可聚焦不显示', () => {
  assert.equal(should('focus', { focusable: false }).reason, 'not_focusable');
});
test('悬停有延迟', () => {
  assert.equal(delay('hover'), 400);
});
test('焦点无延迟', () => {
  assert.equal(delay('focus'), 0);
});
test('重合时偏移', () => {
  const r = avoid({ y: 10, height: 30 }, { y: 20, height: 20 });
  assert.ok(r.overlap);
});
test('不重合不偏移', () => {
  assert.equal(avoid({ y: 100, height: 30 }, { y: 20, height: 20 }).offset, 0);
});
test('可见时关联说明', () => {
  assert.equal(aria('tip', true).describedby, 'tip');
});
test('不可见不关联', () => {
  assert.equal(aria('tip', false).describedby, null);
});
