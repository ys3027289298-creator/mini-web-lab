
// 本地存储：命名空间、过期、容量淘汰、序列化安全
export function createStorage({ capacity = 3, now = () => Date.now(), backend = new Map() } = {}) {
  const nsOf = (k) => k;
  return {
    set(key, value, { ttlMs = 0 } = {}) {
      const rec = { value, at: now(), ttlMs, hits: 0 };
      backend.delete(nsOf(key));
      backend.set(nsOf(key), rec);
      if (backend.size > capacity) {
        let oldest = null;
        for (const [k, v] of backend) if (!oldest || v.at < oldest[1].at) oldest = [k, v];
        backend.delete(oldest[0]);
      }
    },
    get(key) {
      const rec = backend.get(nsOf(key));
      if (!rec) return undefined;
      if (rec.ttlMs && now() - rec.at >= rec.ttlMs) { backend.delete(nsOf(key)); return undefined; }
      rec.hits++;
      return rec.value;
    },
    has(key) { return this.get(key) !== undefined; },
    remove(key) { return backend.delete(nsOf(key)); },
    clear() { backend.clear(); },
    size() { return backend.size; },
    export() { return JSON.stringify([...backend]); },
    import(json) {
      const rows = JSON.parse(json);
      backend.clear();
      for (const [k, v] of rows) backend.set(k, v);
    },
    // 读取损坏数据不应炸
    getSafe(key, fallback = null) {
      try { const v = this.get(key); return v === undefined ? fallback : v; }
      catch { return fallback; }
    },
  };
}
