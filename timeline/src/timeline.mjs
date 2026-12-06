
// 时间线：排序、分组、聚拢、虚拟化窗口
export function sort(events, { desc = true } = {}) {
  return [...events].sort((a, b) => (desc ? b.at - a.at : a.at - b.at));
}

// 分组：同一天的归到一组，组的顺序跟着事件顺序
export function groupByDay(events, { tz = 0 } = {}) {
  const groups = new Map();
  for (const e of sort(events)) {
    const d = new Date(e.at - tz * 3600000).toISOString().slice(0, 10);
    if (!groups.has(d)) groups.set(d, []);
    groups.get(d).push(e);
  }
  return [...groups.entries()].map(([date, items]) => ({ date, items }));
}

// 聚拢：同一个来源在短时间内的大量事件要折叠，否则一屏全是它
export function collapse(events, { windowMs = 60000 } = {}) {
  const out = [];
  const open = new Map();
  for (const e of sort(events, { desc: false })) {
    const key = `${e.source ?? ""}`;
    const cur = open.get(key);
    if (cur && e.at - cur.lastAt <= windowMs) {
      cur.count++;
      cur.lastAt = e.at;
      continue;
    }
    const node = { ...e, count: 1, lastAt: e.at };
    open.set(key, node);
    out.push(node);
  }
  return sort(out);
}

// 虚拟窗口：只渲染可见区间加前后缓冲
export function visibleWindow(items, scrollTop, viewport, rowHeight, { buffer = 3 } = {}) {
  const start = Math.max(0, Math.floor(scrollTop / rowHeight) - buffer);
  const end = Math.min(items.length, Math.ceil((scrollTop + viewport) / rowHeight) + buffer);
  return { start, end, items: items.slice(start, end) };
}
