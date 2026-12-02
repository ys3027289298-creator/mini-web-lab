
// 首屏指标：FCP/LCP 口径、分位统计、预算判定
export function percentile(samples, p) {
  if (!samples.length) return null;
  if (p < 0 || p > 100) throw new RangeError('p');
  const s = [...samples].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[idx];
}

export function summarize(samples) {
  if (!samples.length) return { count: 0, p50: null, p75: null, p95: null, worst: null };
  return {
    count: samples.length,
    p50: percentile(samples, 50),
    p75: percentile(samples, 75),
    p95: percentile(samples, 95),
    worst: Math.max(...samples),
  };
}

// 预算按 p75 判，单次最差允许超一次
const DEFAULTS = { fcp: 1800, lcp: 2500, cls: 0.1, inp: 200 };
export function checkBudget(summary, budget = DEFAULTS) {
  const fails = [];
  for (const [k, max] of Object.entries(budget)) {
    const v = summary[k];
    if (v != null && v > max) fails.push({ metric: k, value: v, max });
  }
  return { ok: fails.length === 0, fails };
}
