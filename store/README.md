# store

全局状态：订阅、批量更新、不可变快照、派生，以及选择器比较策略。

- `node --test` 跑全部自检（含 `test/selectors.test.mjs`，共 208 个用例全仓）。
- `node store/bench/render-count.mjs` 跑 40 输入框表单的渲染次数计数，末尾断言关键结论。

## 核心 API（`src/store.mjs`）

```js
import { createStore, derived } from './src/store.mjs';

const store = createStore({ fields: { f0: '', /* … */ f39: '' }, status: 'idle' });

store.get();                       // 当前快照（不可变更新，外部改不到内部）
store.set({ status: 'saving' });   // 浅合并一次提交；状态同步可见
store.set((s) => ({ fields: { ...s.fields, f7: 'a' } })); // 函数式更新

const off = store.subscribe((state) => render(state));   // 原始订阅，每次 flush 收到最新状态

store.batch(() => {                // 同步作用域合并：最外层结束时只通知一次
  store.set({ fields: { ...store.get().fields, a: 1 } });
  store.set({ fields: { ...store.get().fields, b: 2 } });
});                                // 此处才触发一次订阅通知；batch 内 get() 立即读到新值
```

## 选择器与比较（`src/selectors.mjs`）

```js
import { createSelector, subscribeSelector, subscribeFields, shallowEqual, deepEqual } from './src/selectors.mjs';

// 字段级订阅：每个输入框只订阅自己的原始值，默认 Object.is，O(1) 比较
const bag = subscribeFields(store, ['f0', 'f1' /* …40 个 */]);
// bag.renders.f7 / bag.totalRenders() 可计数；bag.unsubscribeAll() 退订

// 组合字段：记忆化选择器，依赖不变时输出同一引用，combiner 不重算（组合不用算两遍）
const fullName = createSelector(
  [(s) => s.fields.firstName, (s) => s.fields.lastName],
  (a, b) => `${a} ${b}`.trim(),
);

// 选择器必须返回新对象时，用浅比较逐键判等（代价 C = c·k，k = 结构字段数）
subscribeSelector(store, (s) => ({ value: s.fields.f7 }), (v) => input7.update(v), {
  equals: shallowEqual,
});
```

策略结论与渲染计数见 [`DESIGN.md`](./DESIGN.md)（一句话：原始值 + 记忆化 + 浅比较兜底；
通知在同步作用域边界合并刷新；每个 await 边界允许 1 帧一致的中间态；40 框击键
字段级订阅重渲染 1 次，组件级整切片手动浅比较重渲染 40 次，选字段级）。
