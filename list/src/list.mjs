
// 列表：分页、无限滚动、空态、项复用
export function slice(items, page, size) {
  const start = (page - 1) * size;
  return { items: items.slice(start, start + size), total: items.length, hasMore: start + size < items.length };
}

// 无限滚动：加载下一页时不能重复触发，触发点要有提前量
export function shouldLoad(scrollTop, viewport, contentHeight, { offset = 200 } = {}) {
  const nearBottom = scrollTop + viewport >= contentHeight - offset;
  return { load: nearBottom, distance: contentHeight - (scrollTop + viewport) };
}

// 复用：长列表要复用节点，复用的索引由视口位置定出
export function window(items, scrollTop, rowHeight, viewport, { buffer = 5 } = {}) {
  const start = Math.max(0, Math.floor(scrollTop / rowHeight) - buffer);
  const end = Math.min(items.length, Math.ceil((scrollTop + viewport) / rowHeight) + buffer);
  return { start, end, items: items.slice(start, end) };
}

// 空态：区分首次加载中和确实为空，两种给出的提示不同
export function state({ loading, count, error }) {
  if (loading) return "loading";
  if (error) return "error";
  if (!count) return "empty";
  return "ready";
}
