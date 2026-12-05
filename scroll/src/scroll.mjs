
// 滚动行为：锚点保持、方向判定、到底判定、节流
export function direction(prev, next, { threshold = 0 } = {}) {
  const d = next - prev;
  if (Math.abs(d) <= threshold) return 'none';
  return d > 0 ? 'down' : 'up';
}

// 到底：留一点余量，因为不同浏览器的取整不同
export function atBottom({ scrollTop, clientHeight, scrollHeight }, { margin = 2 } = {}) {
  return scrollTop + clientHeight >= scrollHeight - margin;
}

// 恢复位置：内容高度还不足时不能立刻恢复，要等渲染完
export function canRestore(desired, currentMax) {
  return desired <= currentMax;
}

// 节流：滚动事件频率很高，按帧合并
export function createThrottle(fn, { waitMs = 16, now = () => Date.now() } = {}) {
  let last = -Infinity;
  let pending = null;
  return {
    call(...args) {
      const t = now();
      if (t - last >= waitMs) { last = t; fn(...args); return 'called'; }
      pending = args;
      return 'queued';
    },
    flush() {
      if (pending) { const a = pending; pending = null; last = now(); fn(...a); return true; }
      return false;
    },
  };
}

// 无限加载的三个定值：
// 1) 到底余量 = 一行高度 × 系数。固定像素在分数缩放（如 125%）下会被浏览器取整吃掉，
//    行高本身随缩放变化，按整行留余量就永远盖得住取整误差。
export const BOTTOM_MARGIN_FACTOR = 1;
// 2) 冷却 = 一屏数据渲染耗时 × 系数。等新一屏渲染完才允许触发下一页，
//    防止快请求刚返回、用户仍在底部时立刻重复发请求。
export const COOLDOWN_FACTOR = 1;
// 3) 返回恢复：位置和数据一起恢复，数据没覆盖目标区间前不渲染、不定位。
export const RESTORE_STRATEGY = 'together';

export function bottomMargin(rowHeight, { factor = BOTTOM_MARGIN_FACTOR } = {}) {
  return rowHeight * factor;
}

// 到底判定（余量随行高/缩放变化），替代固定像素的 atBottom
export function nearBottom(
  { scrollTop, clientHeight, scrollHeight },
  { rowHeight, factor = BOTTOM_MARGIN_FACTOR } = {},
) {
  return scrollTop + clientHeight >= scrollHeight - bottomMargin(rowHeight, { factor });
}

// 冷却时长：由实测的一屏渲染耗时定出，而不是拍一个固定毫秒数
export function cooldownMs(renderMsPerScreen, { factor = COOLDOWN_FACTOR, minMs = 0 } = {}) {
  return Math.max(minMs, renderMsPerScreen * factor);
}

// 一屏渲染耗时用指数均值估计，单次卡顿/抖动不会把冷却拉歪
export function createRenderMeter({ alpha = 0.5 } = {}) {
  let avg = 0;
  return {
    record(ms) {
      avg = avg === 0 ? ms : avg * (1 - alpha) + ms * alpha;
      return avg;
    },
    get ms() { return avg; },
  };
}

// 纯判定：只看状态与滚动指标，不看事件来源——
// 程序触发的滚动（scrollTo、恢复定位）和用户滚动走同一条判定，否则程序滚动永远不加载。
export function shouldLoad(
  state,
  metrics,
  { rowHeight, factor = BOTTOM_MARGIN_FACTOR, cooldownFactor = COOLDOWN_FACTOR } = {},
) {
  if (state.hasMore === false) return { load: false, reason: 'no-more' };
  if (state.loading) return { load: false, reason: 'loading' };
  const wait = cooldownMs(state.renderMsPerScreen ?? 0, { factor: cooldownFactor });
  if (state.now - (state.lastFinishAt ?? -Infinity) < wait) {
    return { load: false, reason: 'cooldown' };
  }
  if (!nearBottom(metrics, { rowHeight, factor })) {
    return { load: false, reason: 'not-near-bottom' };
  }
  return { load: true, reason: 'ready' };
}

// 加载状态机：loading 标志 + 完成冷却双重去重，时钟可注入，重放同串事件结果确定。
export function createInfiniteLoader({
  rowHeight,
  factor = BOTTOM_MARGIN_FACTOR,
  cooldownFactor = COOLDOWN_FACTOR,
  now = () => Date.now(),
  hasMore = true,
  meter = createRenderMeter(),
} = {}) {
  let loading = false;
  let lastFinishAt = -Infinity;
  let count = 0;
  let more = hasMore;

  function decide(metrics, t = now()) {
    return shouldLoad(
      { loading, hasMore: more, now: t, lastFinishAt, renderMsPerScreen: meter.ms },
      metrics,
      { rowHeight, factor, cooldownFactor },
    );
  }

  return {
    // 只读判定，不改变状态
    check: decide,
    // 判定通过则置 loading，返回判定结果
    maybeLoad(metrics, t = now()) {
      const d = decide(metrics, t);
      if (d.load) loading = true;
      return d;
    },
    // 一页返回：登记渲染耗时并开始冷却
    finish(t = now(), renderMs = 0) {
      if (!loading) return false;
      loading = false;
      lastFinishAt = t;
      if (renderMs > 0) meter.record(renderMs);
      count += 1;
      return true;
    },
    setNoMore() { more = false; },
    get count() { return count; },
    get loading() { return loading; },
  };
}

// 目标滚动区间覆盖到哪些页（行号按页大小换算）
export function pagesCovering(scrollTop, viewportH, rowHeight, pageSize) {
  const firstRow = Math.floor(scrollTop / rowHeight);
  const lastRow = Math.floor((scrollTop + viewportH) / rowHeight);
  const first = Math.floor(firstRow / pageSize);
  const last = Math.floor(lastRow / pageSize);
  const pages = [];
  for (let p = first; p <= last; p += 1) pages.push(p);
  return pages;
}

// 返回恢复计划：缓存能覆盖目标区间就用缓存先补数据再恢复位置；
// 覆盖不了就先拉缺失页，数据到位前不渲染空白，位置和数据同帧恢复。
export function restorePlan(
  { desired, viewportH, rowHeight, pageSize, cachedPages = [] },
  { strategy = RESTORE_STRATEGY } = {},
) {
  if (strategy !== 'together') return { mode: 'anchor', strategy };
  const need = pagesCovering(desired, viewportH, rowHeight, pageSize);
  const cached = new Set(cachedPages);
  const missing = need.filter((p) => !cached.has(p));
  return {
    mode: missing.length === 0 ? 'cache' : 'fetch',
    fetchPages: missing,
    restoreScroll: desired,
    renderBlank: false,
  };
}

// 锚点兜底：缓存补不齐目标区间时，先定位到最近的、确有数据的位置再渲染
export function nearestRestorable(desired, rowHeight, pageSize, cachedPages = []) {
  if (cachedPages.length === 0) return null;
  const targetPage = Math.floor(desired / (rowHeight * pageSize));
  const sorted = [...cachedPages].sort((a, b) => a - b);
  let best = sorted[0];
  for (const p of sorted) {
    if (p <= targetPage) best = p;
  }
  return { page: best, scrollTop: best * pageSize * rowHeight };
}

// 无限滚动 vs 分页按钮：流畅度、可控性各打 0~1，等权求和排序。
// 无限滚动的可控性分建立在位置/数据恢复已修好的前提上；分页每翻一页都要多点一次。
export const STRATEGY_SCORES = {
  'infinite-scroll': { fluency: 0.9, control: 0.6 },
  pagination: { fluency: 0.5, control: 0.9 },
};

export function rankStrategies(
  scores = STRATEGY_SCORES,
  { weights = { fluency: 1, control: 1 } } = {},
) {
  return Object.entries(scores)
    .map(([name, s]) => ({
      name,
      fluency: s.fluency,
      control: s.control,
      score: s.fluency * weights.fluency + s.control * weights.control,
    }))
    .sort((a, b) => (b.score - a.score) || a.name.localeCompare(b.name));
}
