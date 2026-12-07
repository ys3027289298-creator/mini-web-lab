
// 工具栏：溢出折叠、分组、禁用态、键盘导航
export function layout(items, width, { itemWidth = 80, moreWidth = 60 } = {}) {
  const fit = Math.max(0, Math.floor((width - moreWidth) / itemWidth));
  if (items.length <= fit) return { visible: items, overflow: [], needMore: false };
  const n = Math.max(0, fit);
  return { visible: items.slice(0, n), overflow: items.slice(n), needMore: true };
}

// 分组：组之间要有分隔，但折叠的时候分隔不能落在第一项
export function groups(items) {
  const out = [];
  for (const it of items) {
    if (!out.length || out[out.length - 1].id !== it.group) out.push({ id: it.group, items: [] });
    out[out.length - 1].items.push(it);
  }
  return out;
}

// 禁用：禁用项仍然占位，不能因为禁用就重新排布导致位置跳动
export function render(items) {
  return items.map((it) => ({ ...it, disabled: !!it.disabled, tabIndex: it.disabled ? -1 : 0 }));
}

// 键盘：方向键在可用项之间移动，跳过禁用项
export function next(items, current, dir) {
  const enabled = items.map((it, i) => ({ it, i })).filter((x) => !x.it.disabled);
  if (!enabled.length) return -1;
  const pos = enabled.findIndex((x) => x.i === current);
  if (pos < 0) return enabled[0].i;
  const nextPos = (pos + dir + enabled.length) % enabled.length;
  return enabled[nextPos].i;
}
