
// 虚拟滚动：可视范围计算、偏移、动态行高
export function visibleRange({ scrollTop, viewportH, rowH, total, overscan = 2 }) {
  if (rowH <= 0 || total <= 0) return { start: 0, end: 0, offset: 0 };
  const start = Math.max(0, Math.floor(scrollTop / rowH) - overscan);
  const count = Math.ceil(viewportH / rowH) + overscan * 2;
  const end = Math.min(total, start + count);
  return { start, end, offset: start * rowH };
}

// 总高度：虚拟列表要撑起滚动条，否则滚不动
export function totalHeight(total, rowH) {
  return Math.max(0, total * rowH);
}

// 动态行高：用平均高度估算，再按实际测量修正
export function estimateOffset(index, heights, fallbackH) {
  let sum = 0;
  for (let i = 0; i < index; i++) sum += heights[i] ?? fallbackH;
  return sum;
}

// 滚动锚定：数据插入时保持当前可见项不动，避免跳动
export function adjustScrollForInsert(scrollTop, insertedAt, rowH, insertedCount) {
  if (insertedAt * rowH > scrollTop) return scrollTop;
  return scrollTop + rowH * insertedCount;
}
