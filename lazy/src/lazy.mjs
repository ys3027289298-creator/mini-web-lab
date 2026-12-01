
// 懒加载：按可见性触发、预取、失败重试、并发去重、过期回调丢弃
export function createLazyLoader({ load, prefetchMargin = 0, now = () => Date.now(), maxGuards = 64 } = {}) {
  const cache = new Map();
  const pending = new Map();
  const failed = new Map();
  // 在途回调表：token -> 发起时的路由 key。完成即删，所以条目数 = 同时在途的模块数
  const guards = new Map();
  let seq = 0;
  let inFlight = 0;
  let peakInFlight = 0;
  let committed = 0;
  let discarded = 0;

  function openGuard(startKey) {
    // 上界 = 同时在途的懒加载模块数，不超过打开过的标签页数；超过说明 maxGuards 配小了
    if (guards.size >= maxGuards) throw new RangeError(`maxGuards=${maxGuards} 少于在途回调数`);
    const token = seq++;
    guards.set(token, startKey);
    inFlight++;
    peakInFlight = Math.max(peakInFlight, inFlight);
    return token;
  }
  function closeGuard(token) {
    if (guards.delete(token)) inFlight--;
  }

  return {
    async loadOnce(key) {
      if (cache.has(key)) return cache.get(key);
      if (pending.has(key)) return pending.get(key);
      const p = (async () => {
        try {
          const v = await load(key);
          cache.set(key, v);
          failed.delete(key);
          return v;
        } catch (err) {
          failed.set(key, (failed.get(key) ?? 0) + 1);
          throw err;
        } finally { pending.delete(key); }
      })();
      pending.set(key, p);
      return p;
    },
    // 带过期判定的加载：发起时与回调时各取一次 getKey，字符串不等就丢弃结果不渲染。
    // 加载本身仍走 loadOnce，结果留在缓存里，用户切回来可直接命中。
    async loadGuarded(key, { getKey, onCommit } = {}) {
      const startKey = typeof getKey === 'function' ? getKey() : null;
      const token = openGuard(startKey);
      try {
        const value = await this.loadOnce(key);
        const stale = startKey != null && getKey() !== startKey;
        if (stale) {
          discarded++;
          return { committed: false, stale: true, value: undefined };
        }
        onCommit?.(value, key);
        committed++;
        return { committed: true, stale: false, value };
      } finally {
        closeGuard(token);
      }
    },
    // 距视口还有 margin 时就开始加载
    shouldLoad(distanceToViewport) {
      if (!Number.isFinite(distanceToViewport)) return false;
      return distanceToViewport <= prefetchMargin;
    },
    prefetch(keys) { for (const k of keys) this.loadOnce(k).catch(() => {}); },
    failureCount(key) { return failed.get(key) ?? 0; },
    loaded() { return cache.size; },
    inFlightCount() { return inFlight; },
    stats() { return { inFlight, peakInFlight, committed, discarded, guards: guards.size }; },
  };
}

// 路由 key：路径 + 参数序列化，得到字符串。
// 参数排序、尾部斜杠归一，让语义相同的状态相等，避免误丢；
// 只取 path/params，不混入时间戳等每次导航必变的东西，否则判据恒通过、竞态回归。
export function routeKey(state) {
  if (!state) return '';
  const raw = state.path ?? state.route?.path ?? '/';
  const path = raw.replace(/\/+$/, '') || '/';
  const params = state.params ?? {};
  const query = Object.keys(params)
    .sort()
    .map((k) => `${k}=${encodeURIComponent(params[k])}`)
    .join('&');
  return query ? `${path}?${query}` : path;
}
