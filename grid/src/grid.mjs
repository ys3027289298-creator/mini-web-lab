
// 数据网格：列宽、固定列、排序、空态
export function widths(cols, total) {
  const fixed = cols.filter((c) => c.fixed).reduce((a, c) => a + (c.width ?? 100), 0);
  const flex = cols.filter((c) => !c.fixed);
  const left = Math.max(0, total - fixed);
  const each = flex.length ? Math.floor(left / flex.length) : 0;
  return cols.map((c) => ({ name: c.name, width: c.fixed ? (c.width ?? 100) : each }));
}

// 排序：多列排序时后一列只在前一列相等时生效
export function sort(rows, keys) {
  return [...rows].sort((a, b) => {
    for (const k of keys) {
      if (a[k.name] === b[k.name]) continue;
      const r = a[k.name] < b[k.name] ? -1 : 1;
      return k.desc ? -r : r;
    }
    return 0;
  });
}

// 空态：区分加载中和确实为空
export function empty(loading, count) {
  if (loading) return "loading";
  return count === 0 ? "empty" : "ready";
}
