
// 标签热度排序：前端不能依赖接口返回顺序，按时间窗口内的点击数自己排
// 上周火的东西今天不一定火：口径用窗口参数决定，实时就是最近一小时
export const HOUR_MS = 60 * 60 * 1000;
export const WEEK_MS = 7 * 24 * HOUR_MS;
export const DEFAULT_SIZE = 20;

// 窗口内点击聚合：只统计 [now - windowMs, now] 的点击
export function aggregate(events, { now, windowMs }) {
  const counts = new Map();
  const from = now - windowMs;
  for (const e of events) {
    if (e.ts < from || e.ts > now) continue;
    counts.set(e.id, (counts.get(e.id) ?? 0) + 1);
  }
  return counts;
}

// 按点击数排序取前 N。同票按 id 字典序兜底，保证结果确定、不依赖数组原始顺序
export function rankByCounts(tags, counts, { size = DEFAULT_SIZE } = {}) {
  return tags
    .map((t) => ({ tag: t, clicks: counts.get(t.id) ?? 0 }))
    .sort((a, b) => (b.clicks - a.clicks) || (a.tag.id < b.tag.id ? -1 : a.tag.id > b.tag.id ? 1 : 0))
    .slice(0, size)
    .map((r) => r.tag);
}

// 带时间窗口的排序入口，对应"口径换成实时"
export function rank(tags, events, { now, windowMs = HOUR_MS, size = DEFAULT_SIZE } = {}) {
  return rankByCounts(tags, aggregate(events, { now, windowMs }), { size });
}

// 实时口径：最近一小时点击决定第一屏位置
export function realtimeRank(tags, events, options = {}) {
  return rank(tags, events, { ...options, windowMs: HOUR_MS });
}

// 旧口径：上周点击。保留用于对照，上周火的东西今天不一定火
export function weeklyRank(tags, events, options = {}) {
  return rank(tags, events, { ...options, windowMs: WEEK_MS });
}
