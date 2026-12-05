
// 骨架屏的三个数（经验值，落地时允许两成以内误差）：
// MIN_VISIBLE_MS  最短展示时长，取「人眼能感知为一次加载」的下限 200~300ms
// SLOW_MS         预计耗时超过它才值得显示骨架，依据是缓存命中情况
// MAX_ROWS        骨架块数上限：多则接近真实布局但渲染成本高，少则省事但切换跳动
export const MIN_VISIBLE_MS = 300;
export const SLOW_MS = 200;
export const MAX_ROWS = 10;

// 骨架可见时长 = 加载时长与最短时长中较大的那个。
// 数据 200ms 就回来时，骨架也得留到 300ms 再撤，否则刚画出来就被替换，视觉上是一次闪烁。
export function visibleDuration(loadMs, { minMs = MIN_VISIBLE_MS } = {}) {
  return Math.max(loadMs, minMs);
}

// 一次加载的完整时序：startAt 发起，数据在 startAt+loadMs 就绪，骨架最早在最短时长后撤离。
// 纯函数、不读时钟，同样的输入重放两次得到同样的可见时长。
export function timeline({ startAt = 0, loadMs, minMs = MIN_VISIBLE_MS, slowMs = SLOW_MS, cacheHit = false } = {}) {
  const hideAt = startAt + visibleDuration(loadMs, { minMs });
  return {
    show: shouldShow({ estimatedMs: loadMs, cacheHit, slowMs }),
    startAt,
    readyAt: startAt + loadMs,
    hideAt,
    visibleMs: hideAt - startAt,
  };
}

// 显示条件不再是「有没有发起请求」：缓存命中时数据近乎同步就绪，直接渲染；
// 只有预计耗时超过阈值（慢加载）才显示骨架。
export function shouldShow({ estimatedMs, cacheHit = false, slowMs = SLOW_MS } = {}) {
  if (cacheHit) return { show: false, reason: 'cache_hit' };
  if (estimatedMs <= slowMs) return { show: false, reason: 'too_fast' };
  return { show: true, reason: 'slow' };
}

// 骨架块数按真实内容算：用该列表的常见条数预估，而不是数据回来后才知道的真实条数。
// 上限封顶，块太多渲染成本高；封顶后给 ratio 让外层按比例压缩行间距，别直接切掉。
export function shape({ typicalRows = 3, maxRows = MAX_ROWS } = {}) {
  const rows = Math.max(0, Math.min(maxRows, Math.round(typicalRows)));
  return { rows, ratio: typicalRows > maxRows ? maxRows / typicalRows : 1 };
}

// 骨架块高度按真实行高算：lines 行行高加 lines-1 个间距。
// 反例：拍一个固定高度，长列表和短列表的骨架都对不上真实内容，切换瞬间必跳。
export function blockHeight(lineHeight, { lines = 3, gap = 8 } = {}) {
  return lines * lineHeight + (lines - 1) * gap;
}

// 首屏骨架要预留滚动空间：取「按真实布局算出的骨架总高」和「视口高度」的较大值。
// 预留不足时，真实内容比骨架高，滚动条出现又消失，本身就是一次跳动。
export function reservedHeight({ rows, lineHeight, linesPerRow = 1, gap = 8, rowGap = 12, viewportHeight = 0 }) {
  const rowHeight = blockHeight(lineHeight, { lines: linesPerRow, gap });
  const skeletonHeight = rows * rowHeight + Math.max(0, rows - 1) * rowGap;
  return Math.max(skeletonHeight, viewportHeight);
}

// 两种占位方案对照：骨架屏感知快但可能闪且会占位跳动；居中指示简单、零占位跳动但不占布局。
// 两项指标：perceivedMs 感知速度（越小越好），jumpPx 切换瞬间位移（越小越好）。
// 按跳动幅度优先、感知速度其次排序；都打平时按输入顺序，保证结果确定、可重放。
export function chooseStrategy(candidates) {
  return candidates
    .map((c, index) => ({
      ...c,
      perceivedMs: c.type === 'skeleton' ? Math.max(c.loadMs, c.minMs ?? MIN_VISIBLE_MS) : c.loadMs,
      jumpPx: c.type === 'skeleton' ? Math.abs((c.skeletonHeight ?? 0) - (c.contentHeight ?? 0)) : 0,
      index,
    }))
    .sort((a, b) => a.jumpPx - b.jumpPx || a.perceivedMs - b.perceivedMs || a.index - b.index);
}
