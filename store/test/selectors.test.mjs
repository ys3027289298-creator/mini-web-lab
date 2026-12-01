import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../src/store.mjs';
import {
  shallowEqual,
  deepEqual,
  createSelector,
  subscribeSelector,
  subscribeFields,
} from '../src/selectors.mjs';

test('shallowEqual：原始值与同键原始字段', () => {
  assert.equal(shallowEqual(1, 1), true);
  assert.equal(shallowEqual('a', 'a'), true);
  assert.equal(shallowEqual({ a: 1, b: 2 }, { a: 1, b: 2 }), true);
  assert.equal(shallowEqual({ a: 1, b: 2 }, { a: 1, b: 3 }), false);
  assert.equal(shallowEqual({ a: 1 }, { a: 1, b: 2 }), false);
  assert.equal(shallowEqual({ a: 1 }, null), false);
});

test('shallowEqual：数组按索引比较，嵌套对象只比引用', () => {
  assert.equal(shallowEqual([1, 2, 3], [1, 2, 3]), true);
  assert.equal(shallowEqual([1, 2], [1, 3]), false);
  const inner = { x: 1 };
  assert.equal(shallowEqual({ n: inner }, { n: inner }), true);
  assert.equal(shallowEqual({ n: { x: 1 } }, { n: { x: 1 } }), false);
});

test('deepEqual：递归比较嵌套结构并能识别环', () => {
  assert.equal(deepEqual({ a: { b: [1, 2] } }, { a: { b: [1, 2] } }), true);
  assert.equal(deepEqual({ a: { b: [1, 2] } }, { a: { b: [1, 3] } }), false);
  const x = { self: null };
  x.self = x;
  const y = { self: null };
  y.self = y;
  assert.equal(deepEqual(x, y), true);
});

test('createSelector：依赖不变时复用输出引用且 combiner 不重算', () => {
  let runs = 0;
  const sel = createSelector(
    [(s) => s.a, (s) => s.b],
    (a, b) => { runs++; return { sum: a + b }; },
  );
  const s = { a: 1, b: 2, other: 9 };
  const r1 = sel(s);
  const r2 = sel({ ...s, other: 10 }); // 依赖 a/b 引用（原始值）不变
  assert.equal(r1, r2); // 同一对象引用
  assert.equal(runs, 1);
  const r3 = sel({ ...s, b: 3 });
  assert.notEqual(r1, r3);
  assert.deepEqual(r3, { sum: 4 });
  assert.equal(runs, 2);
});

test('createSelector：输入选择器返回临时对象时可用 shallowEqual 记忆', () => {
  let runs = 0;
  const sel = createSelector(
    [(s) => ({ v: s.a })],
    (dep) => { runs++; return dep.v * 2; },
    { equals: shallowEqual },
  );
  assert.equal(sel({ a: 1 }), 2);
  assert.equal(sel({ a: 1, b: 2 }), 2); // 临时对象内容相同 → 依赖未变
  assert.equal(runs, 1);
  assert.equal(sel({ a: 2 }), 4);
  assert.equal(runs, 2);
});

test('subscribeSelector：默认 Object.is，原始字段变化才触发', () => {
  const store = createStore({ a: 0, b: 0 });
  const events = [];
  const off = subscribeSelector(store, (s) => s.a, (next, prev) => events.push([prev, next]));
  store.set({ b: 1 }); // 无关字段
  store.set({ a: 1 });
  store.set({ a: 1 }); // 同值
  assert.deepEqual(events, [[0, 1]]);
  off();
  store.set({ a: 2 });
  assert.deepEqual(events, [[0, 1]]);
});

test('subscribeSelector：返回新对象时必须配 shallowEqual 才不误报', () => {
  const store = createStore({ a: 0 });
  let objectIsRenders = 0;
  const off1 = subscribeSelector(store, (s) => ({ v: s.a }), () => objectIsRenders++);
  let shallowRenders = 0;
  const off2 = subscribeSelector(
    store,
    (s) => ({ v: s.a }),
    () => shallowRenders++,
    { equals: shallowEqual },
  );
  store.set({ a: 0 }); // 根状态更新，但投影内容不变
  assert.equal(objectIsRenders, 1); // 新引用 → Object.is 判定变化（陷阱）
  assert.equal(shallowRenders, 0);  // 浅比较内容相同 → 抑制
  off1(); off2();
});

test('subscribeFields：40 个字段只有被改的那个计数', () => {
  const keys = Array.from({ length: 40 }, (_, i) => `f${i}`);
  const store = createStore({ fields: Object.fromEntries(keys.map((k) => [k, ''])) });
  const bag = subscribeFields(store, keys);
  store.set({ fields: { ...store.get().fields, f7: 'x' } });
  assert.equal(bag.renders.f7, 1);
  assert.equal(bag.totalRenders(), 1);
  assert.equal(bag.renders.f0, 0);
  bag.unsubscribeAll();
  store.set({ fields: { ...store.get().fields, f7: 'y' } });
  assert.equal(bag.renders.f7, 1); // 退订后不再计数
});

test('字段级订阅 + batch：三字段一次 action 只 flush 一次，三个组件各渲染一次', () => {
  const keys = ['a', 'b', 'c'];
  const store = createStore({ fields: { a: 0, b: 0, c: 0 } });
  const bag = subscribeFields(store, keys);
  let flushes = 0;
  store.subscribe(() => flushes++);
  store.batch(() => {
    store.set({ fields: { ...store.get().fields, a: 1 } });
    store.set({ fields: { ...store.get().fields, b: 2 } });
    store.set({ fields: { ...store.get().fields, c: 3 } });
  });
  assert.equal(flushes, 1);
  assert.deepEqual({ ...bag.renders }, { a: 1, b: 1, c: 1 });
  assert.equal(bag.totalRenders(), 3);
});

test('batch 内同步提交：get 立即读到新值，通知在最外层作用域结束后一次发出', () => {
  const store = createStore({ n: 0 });
  let calls = 0;
  store.subscribe(() => calls++);
  let inside;
  store.batch(() => {
    store.batch(() => store.set({ n: 1 })); // 嵌套 batch
    inside = store.get().n;
    assert.equal(calls, 0);
  });
  assert.equal(inside, 1);
  assert.equal(calls, 1);
  assert.equal(store.get().n, 1);
});
