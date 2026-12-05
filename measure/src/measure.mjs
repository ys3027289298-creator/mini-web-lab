
// 尺寸测量：缓存与失效、防抖、取整、批量
export function createCache({ now = () => Date.now(), ttlMs = 100 } = {}) {
  const m = new Map();
  return {
    get(key, value) {
      const hit = m.get(key);
      const t = now();
      if (hit && t - hit.at < ttlMs) return { value: hit.v, cached: true };
      // 读一次会触发布局计算，连续读要合并
      m.set(key, { v: value, at: t });
      return { value, cached: false };
    },
    invalidate(key) { return key === undefined ? m.clear() : m.delete(key); },
    get size() { return m.size; },
  };
}

// 取整：小数像素会让文字发虚，要按设备像素比取整
export function round(px, dpr = 1) {
  if (!(dpr > 0)) return Math.round(px);
  return Math.round(px * dpr) / dpr;
}

// 抖：滚动或缩放时尺寸会连续变，只在停下来之后才算
export function createDebounce({ waitMs = 100, now = () => Date.now() } = {}) {
  let last = -Infinity;
  return (t = now()) => {
    if (t - last < waitMs) return { run: false };
    last = t;
    return { run: true };
  };
}

// 批量：一次遍历里读多组尺寸，避免反复触发布局
export function batchReads(reads) {
  const out = {};
  for (const [k, fn] of Object.entries(reads)) out[k] = fn();
  return out;
}

// 偏差：测量值与实际渲染值差太多说明测量时机不对（比如字体还没加载）
export function mismatch(measured, actual, { tolerance = 1 } = {}) {
  return { diff: Math.abs(measured - actual), ok: Math.abs(measured - actual) <= tolerance };
}
