
// 停留时长分析：中位数 1.8 秒、四分之三的用户不到 3 秒就离开
// 1.8 秒不够勾选任何东西——时长要和"完成一次主动作需要多久"放在一起看

// 分位数：线性插值（R-7 口径），输入乱序也能算，空数组返回 null
export function percentile(samples, p) {
  if (!samples.length) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  if (p <= 0) return sorted[0];
  if (p >= 1) return sorted[sorted.length - 1];
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos);
  const frac = pos - lo;
  if (lo + 1 >= sorted.length) return sorted[lo];
  return sorted[lo] + (sorted[lo + 1] - sorted[lo]) * frac;
}

export const median = (samples) => percentile(samples, 0.5);
export const q3 = (samples) => percentile(samples, 0.75);

// 时长是否够完成一次主动作（勾选条件）。阈值由调用方按实测操作耗时注入
export function canAct(dwellMs, minActionMs) {
  return dwellMs >= minActionMs;
}

// 有多大比例的会话停留时长够完成主动作——1.8 秒中位数对应的是大部分人不够
export function actionableShare(samples, minActionMs) {
  if (!samples.length) return 0;
  const hit = samples.filter((d) => canAct(d, minActionMs)).length;
  return hit / samples.length;
}

// 不到 limit 的样本占比，对应"四分之三的用户不到 3 秒就离开"
export function shareUnder(samples, limit) {
  if (!samples.length) return 0;
  return samples.filter((d) => d < limit).length / samples.length;
}
