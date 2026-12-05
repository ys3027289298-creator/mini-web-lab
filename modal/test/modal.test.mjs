
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStack, createScrollLock, layerMaxHeight, layerScrollBox, shouldClose } from '../src/modal.mjs';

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
test('锁滚动固定页面并记录偏移', () => {
  const doc = { body: { style: {} }, scrollX: 0, scrollY: 420 };
  const l = createScrollLock(doc);
  l.lock();
  assert.equal(doc.body.style.position, 'fixed');
  assert.equal(doc.body.style.top, '-420px');
});
test('解锁恢复页面偏移', () => {
  const doc = { body: { style: {} }, scrollX: 10, scrollY: 420 };
  let moved = null;
  doc.scrollTo = (x, y) => { moved = [x, y]; };
  const l = createScrollLock(doc);
  l.lock();
  l.unlock();
  assert.deepEqual(moved, [10, 420]);
  assert.equal(doc.body.style.position, '');
  assert.equal(doc.body.style.top, '');
});
test('重放两次位置一致', () => {
  const doc = { body: { style: {} }, scrollX: 5, scrollY: 333 };
  const seen = [];
  doc.scrollTo = (x, y) => { seen.push([x, y]); };
  const l = createScrollLock(doc);
  l.lock(); l.unlock();
  l.lock(); l.unlock();
  assert.deepEqual(seen, [[5, 333], [5, 333]]);
});
test('引用计数只有最后一层真正解锁', () => {
  const doc = { body: { style: {} }, scrollX: 0, scrollY: 0 };
  doc.scrollTo = () => {};
  const l = createScrollLock(doc);
  const s = createStack(l);
  s.open('a');
  assert.equal(s.open('b').ok, true);
  assert.equal(l.count, 2);
  // 下层关不掉，上层关掉后锁仍在
  assert.equal(s.close('b').ok, true);
  assert.equal(l.locked, true);
  assert.equal(l.count, 1);
  s.close('a');
  assert.equal(l.locked, false);
});
test('重复上锁不重复记录偏移', () => {
  const doc = { body: { style: {} }, scrollX: 0, scrollY: 100 };
  let moved = null;
  doc.scrollTo = (x, y) => { moved = [x, y]; };
  const l = createScrollLock(doc);
  l.lock();
  doc.scrollY = 200;
  assert.equal(l.lock(), false);
  l.unlock();
  assert.equal(l.locked, true);
  l.unlock();
  assert.deepEqual(moved, [0, 100]);
});
test('滚动容器高度等于可视高减边距', () => {
  assert.equal(layerMaxHeight(800, { top: 40, bottom: 40 }), 720);
});
test('边距超过可视高不为负', () => {
  assert.equal(layerMaxHeight(100, { top: 80, bottom: 40 }), 0);
});
test('弹层自身成为滚动容器', () => {
  const box = layerScrollBox(700, { top: 30, bottom: 30 });
  assert.deepEqual(box, { maxHeight: 640, overflowY: 'auto', overscrollBehavior: 'contain' });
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
