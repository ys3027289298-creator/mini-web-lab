
// 数据表格：列固定、排序、选择、分组
export function sortRows(rows, key, dir = 'asc') {
  const sign = dir === 'desc' ? -1 : 1;
  return [...rows].sort((a, b) => {
    const x = a[key], y = b[key];
    if (x === y) return 0;
    if (x === null || x === undefined) return 1;
    if (y === null || y === undefined) return -1;
    return (x > y ? 1 : -1) * sign;
  });
}

// 全选：只作用于当前页，不能把其他页也选上
export function toggleAll(selected, pageIds, on) {
  const s = new Set(selected);
  for (const id of pageIds) { if (on) s.add(id); else s.delete(id); }
  return s;
}

// 半选：当前页部分选中
export function pageState(selected, pageIds) {
  const n = pageIds.filter((id) => selected.has(id)).length;
  if (n === 0) return 'none';
  if (n === pageIds.length) return 'all';
  return 'partial';
}

// 固定列：左侧固定的总宽度要参与剩余宽度计算
export function layout(totalWidth, columns) {
  const left = columns.filter((c) => c.fixed === 'left').reduce((a, c) => a + c.width, 0);
  const right = columns.filter((c) => c.fixed === 'right').reduce((a, c) => a + c.width, 0);
  const rest = totalWidth - left - right;
  return { left, right, rest: rest < 0 ? 0 : rest };
}

// 分组：按字段聚合，组内保持原有顺序
export function groupBy(rows, key) {
  const m = new Map();
  for (const r of rows) {
    const k = r[key];
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(r);
  }
  return [...m.entries()].map(([k, list]) => ({ key: k, rows: list }));
}
