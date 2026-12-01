// 选择器比较策略：
//   1) 单字段/原始值选择器直接返回 state 上的稳定引用，用 Object.is 比较，O(1)；
//   2) 组合选择器用 createSelector 记忆化——依赖不变时复用同一个输出引用，
//      下游 Object.is 就能判定，不会因为每次返回新对象而「永远变」；
//   3) 选择器确实要拼出新对象时，用 shallowEqual 逐键比较，代价 C = c*k，
//      k 是返回结构的字段数（本仓库表单场景 k=40）；
//   4) 只有嵌套结构才退到 deepEqual，代价 C = c*n，n 是叶子节点总数。
//
// 代价式子（每次通知、每个订阅者各比较一次）：
//   C_ObjectIs = O(1)
//   C_shallow  = k * c_eq        （k = 顶层键数）
//   C_deep     = n * c_leaf      （n = 递归到的叶子数，n >= k）

export function shallowEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!Object.is(a[i], b[i])) return false;
    }
    return true;
  }
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!Object.is(a[k], b[k])) return false;
  }
  return true;
}

// 深比较：递归遍历到原始叶子。带一个简单的环保护，避免循环引用栈溢出。
export function deepEqual(a, b, seen = new WeakMap()) {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (typeof a === 'function' || typeof b === 'function') return false;

  const seenA = seen.get(a);
  if (seenA && seenA.get(b)) return true;
  let pair = seenA;
  if (!pair) {
    pair = new WeakMap();
    seen.set(a, pair);
  }
  pair.set(b, true);

  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i], seen)) return false;
    }
    return true;
  }

  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
    if (!deepEqual(a[k], b[k], seen)) return false;
  }
  return true;
}

/**
 * 记忆化选择器：deps 是一组输入选择器，combiner 只在任一依赖结果按 equals
 * 判定为变化时才重新执行。返回值引用在依赖不变期间保持稳定——这是解决
 * 「组合字段每次算两次 / 新引用导致浅比较永远判定变化」的关键。
 *
 * 默认依赖用 Object.is（要求输入选择器返回状态切片或原始值，引用随不可变
 * 更新稳定）；若输入选择器本身返回临时对象，可传 { equals: shallowEqual }。
 */
export function createSelector(deps, combiner, { equals = Object.is } = {}) {
  let cached = false;
  let lastDeps = [];
  let lastResult;
  return function selector(...args) {
    const nextDeps = deps.map((d) => d(...args));
    if (cached && nextDeps.length === lastDeps.length && nextDeps.every((d, i) => equals(d, lastDeps[i]))) {
      return lastResult;
    }
    lastDeps = nextDeps;
    lastResult = combiner(...nextDeps);
    cached = true;
    return lastResult;
  };
}

/**
 * 在 createStore 返回的 store 上做选择器订阅：
 * 每次 store 通知都跑一次 selector，再用 equals 与上一次结果比较；
 * 只有判定变化时才调用 listener(next, prev)，从而把「通知扇出」收敛成
 * 「真正需要重渲染的组件」。
 *
 * 这是字段级订阅的最小内核：每个输入框一个 selector(s => state.fields[k])，
 * equals 用默认 Object.is，击键时只有被改字段对应的 listener 触发。
 *
 * 返回退订函数。
 */
export function subscribeSelector(store, selector, listener, { equals = Object.is } = {}) {
  let prev = selector(store.get());
  const unsubscribe = store.subscribe((state) => {
    const next = selector(state);
    if (equals(next, prev)) return;
    const old = prev;
    prev = next;
    listener(next, old);
  });
  return function unsubscribeSelector() {
    unsubscribe();
  };
}

/**
 * 为 N 个同构字段批量建立字段级订阅（表单 40 个输入框的标准接法）。
 * fieldsKey 指向状态里的字段表（默认 state.fields），返回每个字段的
 * 退订函数与每个字段的渲染计数（便于自测/基准统计）。
 */
export function subscribeFields(store, keys, { rootKey = 'fields', onFieldChange } = {}) {
  const unsubs = [];
  const renders = Object.fromEntries(keys.map((k) => [k, 0]));
  for (const k of keys) {
    const off = subscribeSelector(
      store,
      (state) => state[rootKey][k],
      (next, prev) => {
        renders[k]++;
        onFieldChange?.(k, next, prev);
      },
    );
    unsubs.push(off);
  }
  return {
    renders,
    unsubscribeAll() {
      for (const off of unsubs) off();
    },
    totalRenders() {
      return keys.reduce((sum, k) => sum + renders[k], 0);
    },
  };
}
