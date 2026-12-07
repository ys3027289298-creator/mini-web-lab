
// 骨架屏：行数估算、置信度、切换时机
export function rows(height, rowHeight, min = 3) {
  return Math.max(min, Math.round(height / rowHeight));
}

// 置信度：内容高度和估算差太多就不该显示骨架
export function trust(estimate, actual) {
  if (!actual) return { ok: false, reason: "no_actual" };
  const diff = Math.abs(estimate - actual) / actual;
  return { ok: diff <= 0.3, diff };
}

// 切换：骨架要在数据到的那一帧换成内容，先换后渲染会闪
export function swap(loaded, painted) {
  if (!loaded) return { phase: "shimmer" };
  if (!painted) return { phase: "holding" };
  return { phase: "content" };
}
