
// 路径漏斗：把行为路径往前推一步，看用户从标签页往哪去
// 主动作是勾选条件；不勾选直接去列表页，等于筛选入口没起作用
export const TABS_PAGE = 'tabs';
export const LIST_PAGE = 'list';
export const FILTER_ACTION = 'filter';

// 单条会话归类：以首次进入标签页为起点，看之后先发生勾选还是先去列表页
export function classify(path) {
  const start = path.indexOf(TABS_PAGE);
  if (start < 0) return 'not_entered';
  for (const step of path.slice(start + 1)) {
    if (step === FILTER_ACTION) return 'used_filter';
    if (step === LIST_PAGE) return 'skipped';
  }
  return 'bounced';
}

// 整批会话的漏斗统计
export function funnelStats(paths) {
  const stats = {
    entered: 0,
    usedFilter: 0,
    skipped: 0,
    bounced: 0,
    notEntered: 0,
  };
  for (const path of paths) {
    const kind = classify(path);
    if (kind === 'not_entered') { stats.notEntered += 1; continue; }
    stats.entered += 1;
    if (kind === 'used_filter') stats.usedFilter += 1;
    else if (kind === 'skipped') stats.skipped += 1;
    else stats.bounced += 1;
  }
  const rate = (n) => (stats.entered ? n / stats.entered : 0);
  return {
    ...stats,
    // 跳过率：进了标签页却没勾选、直接去列表页的比例
    skipRate: rate(stats.skipped),
    filterRate: rate(stats.usedFilter),
    bounceRate: rate(stats.bounced),
  };
}

// 筛选入口是否起作用：跳过率超过容忍线即判定失效，容忍线由调用方注入
export function filterEntryEffective(paths, { maxSkipRate = 0.5 } = {}) {
  const s = funnelStats(paths);
  return { effective: s.entered > 0 && s.skipRate <= maxSkipRate, stats: s };
}
