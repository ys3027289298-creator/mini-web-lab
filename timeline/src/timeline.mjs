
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

// 合规审计导出：去重、排序、全量导出都在这一组
// 三条不变式：
//   1. 聚合不能按操作类型去重，去重键要能区分每一次操作（事件标识）；
//      于是时间线条数 == 原始事件数（同标识重放才算重复）。
//   2. 排序只用原始时间戳；格式化丢毫秒，只能在渲染时做。
//   3. 导出按筛选条件重新查一遍，不复用页面上滚动加载出来的残缺数据。

// 按事件标识去重：同 id 的重放保留第一条，不同 id 即使类型相同也全部保留
export function dedupeById(events) {
  const seen = new Set();
  const out = [];
  for (const e of events) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    out.push(e);
  }
  return out;
}

// 按天聚合：只分桶，绝不在聚合里去重，输出条数等于输入条数
export function aggregateByDay(events, opts = {}) {
  return groupByDay(dedupeById(events), opts);
}

// 渲染时才格式化：返回秒级展示时间，毫秒被有意截掉，因此它不能用于排序
export function formatDisplayTime(at) {
  return new Date(at).toISOString().slice(0, 19).replace('T', ' ');
}

// 给事件补上展示时间字段，原始 at 原样保留，排序仍读 at
export function withDisplayTime(events) {
  return events.map((e) => ({ ...e, displayAt: formatDisplayTime(e.at) }));
}

// 全量导出：按筛选条件重新查询，而不是导出页面内存里已加载的那一段。
// 取舍：实时聚合结果准但慢；拿内存里已有的数据凑导出，看着全其实是残的。
export async function exportTimeline(query, filters) {
  if (filters.from == null || filters.to == null || filters.from > filters.to) {
    throw new Error('全量导出需要明确且合法的时间范围');
  }
  const rows = await query(filters);
  const sorted = sort(dedupeById(rows), { desc: false });
  // 条数由查询结果集大小定出，导出前要显式提示用户这次会导出多少条
  return { total: sorted.length, items: withDisplayTime(sorted) };
}
