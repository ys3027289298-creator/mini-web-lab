
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStack, createScrollLock, shouldClose } from '../src/modal.mjs';

test('打开返回层级', () => {
  const s = createStack();
  assert.equal(s.open('a').z, 1001);
});
test('重复打开被拒', () => {
  const s = createStack();
  s.open('a');
  assert.equal(s.open('a').reason, 'exists');
});
test('只能关最上层', () => {
  const s = createStack();
  s.open('a'); s.open('b');
  assert.equal(s.close('a').reason, 'not_top');
});
test('关最上层成功', () => {
  const s = createStack();
  s.open('a'); s.open('b');
  assert.equal(s.close('b').ok, true);
  assert.equal(s.top().id, 'a');
});
test('关闭回调带原因', () => {
  let r = null;
  const s = createStack();
  s.open('a', { onClose: (x) => { r = x; } });
  s.close('a');
  assert.equal(r, 'manual');
});
test('关不存在的层', () => {
  assert.equal(createStack().close('x').reason, 'not_found');
});
test('锁滚动保存原值', () => {
  const doc = { body: { style: { overflow: 'auto' } } };
  const l = createScrollLock(doc);
  l.lock();
  assert.equal(doc.body.style.overflow, 'hidden');
  l.unlock();
  assert.equal(doc.body.style.overflow, 'auto');
});
test('重复加锁返回 false', () => {
  const doc = { body: { style: {} } };
  const l = createScrollLock(doc);
  l.lock();
  assert.equal(l.lock(), false);
});
test('未加锁解锁返回 false', () => {
  const doc = { body: { style: {} } };
  assert.equal(createScrollLock(doc).unlock(), false);
});
test('遮罩可配置关闭', () => {
  assert.equal(shouldClose('mask', { closeOnMask: false }), false);
});
test('Esc 可配置关闭', () => {
  assert.equal(shouldClose('esc', { closeOnEsc: false }), false);
});
test('默认都允许关闭', () => {
  assert.equal(shouldClose('mask'), true);
});
