
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore, derived } from '../src/store.mjs';

test('初始状态', () => {
  assert.deepEqual(createStore({ a: 1 }).get(), { a: 1 });
});
test('set 合并', () => {
  const s = createStore({ a: 1, b: 2 });
  s.set({ b: 3 });
  assert.deepEqual(s.get(), { a: 1, b: 3 });
});
test('set 函数式更新', () => {
  const s = createStore({ n: 1 });
  s.set((st) => ({ n: st.n + 1 }));
  assert.equal(s.get().n, 2);
});
test('订阅被通知', () => {
  const s = createStore({ a: 0 });
  let got = null;
  s.subscribe((v) => { got = v.a; });
  s.set({ a: 5 });
  assert.equal(got, 5);
});
test('取消订阅后不再通知', () => {
  const s = createStore({ a: 0 });
  let n = 0;
  const off = s.subscribe(() => n++);
  s.set({ a: 1 });
  off();
  s.set({ a: 2 });
  assert.equal(n, 1);
});
test('batch 只通知一次', () => {
  const s = createStore({ a: 0 });
  let n = 0;
  s.subscribe(() => n++);
  s.batch(() => { s.set({ a: 1 }); s.set({ a: 2 }); });
  assert.equal(n, 1);
  assert.equal(s.get().a, 2);
});
test('batch 内嵌套也合并', () => {
  const s = createStore({ a: 0 });
  let n = 0;
  s.subscribe(() => n++);
  s.batch(() => { s.set({ a: 1 }); s.batch(() => s.set({ a: 2 })); });
  assert.equal(n, 1);
});
test('状态不可被外部改写', () => {
  const s = createStore({ a: 1 });
  const snap = s.get();
  s.set({ a: 2 });
  assert.equal(snap.a, 1);
});
test('派生值随状态变', () => {
  const s = createStore({ list: [1, 2] });
  const d = derived(s, (st) => st.list.length);
  assert.equal(d.get(), 2);
  s.set({ list: [1, 2, 3] });
  assert.equal(d.sync(), true);
  assert.equal(d.get(), 3);
});
test('派生值未变时 sync 返回 false', () => {
  const s = createStore({ a: 1, b: 2 });
  const d = derived(s, (st) => st.a);
  s.set({ b: 9 });
  assert.equal(d.sync(), false);
});
