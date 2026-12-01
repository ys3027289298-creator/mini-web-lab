
// i18n 布局：按文案长度分布规划按钮宽度，密度不足时转自适应，溢出兜底按可感知错误数排序

// 最近秩分位数：返回最小的 x，使 q 比例的样本不超过 x（q=0.95 时至多 5% 样本溢出）
export function percentile(samples, q) {
  if (!Array.isArray(samples) || samples.length === 0) throw new Error('percentile 需要非空样本');
  if (!(q > 0 && q <= 1)) throw new Error('q 须在 (0, 1] 区间');
  const sorted = [...samples].sort((a, b) => a - b);
  const rank = Math.ceil(q * sorted.length);
  return sorted[rank - 1];
}

// 信息密度：文字宽度占按钮总宽度的比例；低于临界值（默认 0.6）说明空白突兀
export function density(textWidth, buttonWidth) {
  if (!(buttonWidth > 0)) throw new Error('按钮宽度须为正');
  return textWidth / buttonWidth;
}

// 各语言规划宽度 = 分布的 (1 - 可接受溢出比例) 分位；容忍度 5% → P95
export function planWidths(dist, { overflowTolerance = 0.05 } = {}) {
  const q = 1 - overflowTolerance;
  return Object.fromEntries(
    Object.entries(dist).map(([lang, samples]) => [lang, percentile(samples, q)])
  );
}

// 布局决策：
// 固定宽度取所有语言规划宽度的最大值（加横向内边距 padding）；
// 任一语言在该宽度下密度严格低于 minDensity，固定方案作废，改用按语言自适应宽度。
export function chooseLayout({ dist, overflowTolerance = 0.05, minDensity = 0.6, padding = 0 }) {
  const entries = Object.entries(dist);
  if (entries.length === 0) throw new Error('dist 不能为空');
  const q = 1 - overflowTolerance;
  const textWidths = Object.fromEntries(entries.map(([lang, samples]) => [lang, percentile(samples, q)]));
  const widest = Math.max(...Object.values(textWidths));
  const fixedButtonWidth = widest + padding;
  const densities = Object.fromEntries(
    Object.entries(textWidths).map(([lang, w]) => [lang, density(w, fixedButtonWidth)])
  );
  const [worstLang] = Object.entries(densities).reduce((a, b) => (b[1] < a[1] ? b : a));
  const adaptive = Object.fromEntries(
    Object.entries(textWidths).map(([lang, w]) => [lang, w + padding])
  );
  return {
    q,
    strategy: densities[worstLang] < minDensity ? 'adaptive' : 'fixed',
    fixed: { buttonWidth: fixedButtonWidth },
    adaptive,
    textWidths,
    densities,
    worst: { lang: worstLang, density: densities[worstLang] },
  };
}

// 溢出兜底折算（在同一批溢出样本上统计事件数）：
// 省略号：截断本身 1 个可感知错误 + 恢复成本（用户去别处找完整文案的额外动作，默认 1）
// 换行：信息保留，仅高度变化/页面跳动按 shiftCost（默认 1）计
// 错误数相等时，保留信息的换行优先
export function chooseFallback({ ellipsis, wrap }) {
  const ellipsisErrors = ellipsis.events * (1 + (ellipsis.recoveryCost ?? 1));
  const wrapErrors = wrap.events * (wrap.shiftCost ?? 1);
  return {
    pick: wrapErrors <= ellipsisErrors ? 'wrap' : 'ellipsis',
    errors: { ellipsis: ellipsisErrors, wrap: wrapErrors },
  };
}
