
// 下拉菜单：展开收起、搜索过滤、分组、多选
export function toggle(state, { force = null } = {}) {
  const open = force === null ? !state.open : force;
  return { open, query: open ? (state.query ?? "") : "" };
}

// 过滤：查询要同时匹配标签和值，只匹配标签会漏掉按值搜索
export function filter(items, query) {
  const q = String(query ?? "").trim().toLowerCase();
  if (!q) return items;
  return items.filter((it) =>
    String(it.label ?? "").toLowerCase().includes(q) ||
    String(it.value ?? "").toLowerCase().includes(q));
}

// 分组：过滤之后空的分组要丢掉，否则菜单里全是空标题
export function group(items, keyOf) {
  const m = new Map();
  for (const it of items) {
    const k = keyOf(it);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(it);
  }
  return [...m.entries()].filter(([, v]) => v.length).map(([key, list]) => ({ key, items: list }));
}

// 多选：选中集合与显示值要分开，显示值在收起时是一句话
export function summarize(selected, { max = 2 } = {}) {
  if (!selected.length) return { text: "", count: 0 };
  if (selected.length <= max) return { text: selected.join("、"), count: selected.length };
  return { text: selected.slice(0, max).join("、") + " 等 " + selected.length + " 项", count: selected.length };
}
