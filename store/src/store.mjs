
// 状态管理：订阅、批量更新、不可变快照、派生
export function createStore(initial) {
  let state = { ...initial };
  const subs = new Set();
  let batching = 0;
  let dirty = false;
  const notify = () => {
    if (batching) { dirty = true; return; }
    for (const s of subs) s(state);
  };
  return {
    get: () => state,
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    set(patch) {
      const next = typeof patch === 'function' ? patch(state) : patch;
      state = { ...state, ...next };
      notify();
    },
    batch(fn) {
      batching++;
      try { fn(); } finally {
        batching--;
        if (!batching && dirty) { dirty = false; notify(); }
      }
    },
    select(fn) { return fn(state); },
    reset(next = {}) { state = { ...next }; notify(); },
  };
}

export function derived(store, fn, { equals = Object.is } = {}) {
  let last = fn(store.get());
  return {
    get: () => last,
    sync() {
      const v = fn(store.get());
      const changed = !equals(v, last);
      last = v;
      return changed;
    },
  };
}
