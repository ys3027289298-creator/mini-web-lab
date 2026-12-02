
// 懒加载：按可见性触发、预取、失败重试、并发去重
export function createLazyLoader({ load, prefetchMargin = 0, now = () => Date.now() } = {}) {
  const cache = new Map();
  const pending = new Map();
  const failed = new Map();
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
    // 距视口还有 margin 时就开始加载
    shouldLoad(distanceToViewport) {
      if (!Number.isFinite(distanceToViewport)) return false;
      return distanceToViewport <= prefetchMargin;
    },
    prefetch(keys) { for (const k of keys) this.loadOnce(k).catch(() => {}); },
    failureCount(key) { return failed.get(key) ?? 0; },
    loaded() { return cache.size; },
  };
}
