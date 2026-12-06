
// 面包屑：路径拆分、截断、末项不可点、与路由匹配
export function build(path, titles) {
  const parts = String(path ?? "").split("/").filter(Boolean);
  const out = [];
  let acc = "";
  for (const p of parts) {
    acc += "/" + p;
    out.push({ path: acc, title: titles[p] ?? p, isLast: false });
  }
  if (out.length) out[out.length - 1].isLast = true;
  return out;
}

// 截断：层级太深时只留首项、省略号、末两项
export function truncate(items, { max = 4 } = {}) {
  if (items.length <= max) return items;
  return [items[0], { ellipsis: true }, ...items.slice(-(max - 2))];
}

// 可点击：末项代表当前页，不该再链到自己
export function clickable(item) {
  return !item.isLast && !item.ellipsis;
}

// 结构化数据：面包屑要给搜索引擎一份带层级的标记
export function structured(items) {
  return items.filter((i) => !i.ellipsis).map((i, idx) => ({
    "@type": "ListItem",
    position: idx + 1,
    name: i.title,
    item: i.path,
  }));
}
