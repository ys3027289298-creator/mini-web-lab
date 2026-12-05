
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  direction, atBottom, canRestore, createThrottle,
  BOTTOM_MARGIN_FACTOR, COOLDOWN_FACTOR, RESTORE_STRATEGY,
  bottomMargin, nearBottom, cooldownMs, createRenderMeter,
  shouldLoad, createInfiniteLoader, pagesCovering, restorePlan,
  nearestRestorable, rankStrategies, STRATEGY_SCORES,
} from '../src/scroll.mjs';

test('向下', () => {
  assert.equal(direction(10, 20), 'down');
});
test('向上', () => {
  assert.equal(direction(20, 10), 'up');
});
test('不动', () => {
  assert.equal(direction(10, 10), 'none');
});
test('阈值内视为不动', () => {
  assert.equal(direction(10, 12, { threshold: 5 }), 'none');
});
test('到底', () => {
  assert.equal(atBottom({ scrollTop: 900, clientHeight: 100, scrollHeight: 1000 }), true);
});
test('未到底', () => {
  assert.equal(atBottom({ scrollTop: 800, clientHeight: 100, scrollHeight: 1000 }), false);
});
test('余量内算到底', () => {
  assert.equal(atBottom({ scrollTop: 899, clientHeight: 100, scrollHeight: 1000 }), true);
});
test('内容够高可恢复', () => {
  assert.equal(canRestore(500, 600), true);
});
test('内容不够不可恢复', () => {
  assert.equal(canRestore(700, 600), false);
});
test('节流首次立即执行', () => {
  let t = 0;
  const calls = [];
  const th = createThrottle((v) => calls.push(v), { waitMs: 100, now: () => t });
  assert.equal(th.call(1), 'called');
  assert.deepEqual(calls, [1]);
});
test('间隔内排队', () => {
  let t = 0;
  const calls = [];
  const th = createThrottle((v) => calls.push(v), { waitMs: 100, now: () => t });
  th.call(1);
  t = 10;
  assert.equal(th.call(2), 'queued');
  assert.equal(calls.length, 1);
});
test('flush 执行排队的', () => {
  let t = 0;
  const calls = [];
  const th = createThrottle((v) => calls.push(v), { waitMs: 100, now: () => t });
  th.call(1); t = 10; th.call(2);
  assert.equal(th.flush(), true);
  assert.deepEqual(calls, [1, 2]);
});

// —— 修复一：到底余量随行高（缩放）变化 ——
test('余量等于一行高度乘系数', () => {
  assert.equal(bottomMargin(40), 40 * BOTTOM_MARGIN_FACTOR);
  assert.equal(bottomMargin(40, { factor: 1.5 }), 60);
});
test('分数缩放后行高变大，判定仍留得住余量', () => {
  // 125% 缩放：CSS 40px 的行实测约 50px；固定 2px 余量会被取整吃掉
  const metrics = { scrollTop: 850, clientHeight: 100, scrollHeight: 1000 };
  assert.equal(nearBottom(metrics, { rowHeight: 50 }), true);
  assert.equal(nearBottom(metrics, { rowHeight: 40 }), false);
});
test('未进入余量不触发', () => {
  assert.equal(
    nearBottom({ scrollTop: 800, clientHeight: 100, scrollHeight: 1000 }, { rowHeight: 40 }),
    false,
  );
});

// —— 修复二：loading 标志 + 完成冷却双重去重 ——
test('冷却等于一屏渲染耗时乘系数', () => {
  assert.equal(cooldownMs(120), 120 * COOLDOWN_FACTOR);
  assert.equal(cooldownMs(120, { minMs: 200 }), 200);
});
test('渲染耗时用指数均值估计', () => {
  const m = createRenderMeter({ alpha: 0.5 });
  m.record(100);
  assert.equal(m.record(200), 150);
});
test('加载中不重复触发', () => {
  const d = shouldLoad(
    { loading: true, hasMore: true, now: 0, renderMsPerScreen: 0 },
    { scrollTop: 950, clientHeight: 100, scrollHeight: 1000 },
    { rowHeight: 40 },
  );
  assert.equal(d.load, false);
  assert.equal(d.reason, 'loading');
});
test('刚返回仍在冷却期，不立刻再请求', () => {
  const d = shouldLoad(
    { loading: false, hasMore: true, now: 100, lastFinishAt: 50, renderMsPerScreen: 120 },
    { scrollTop: 950, clientHeight: 100, scrollHeight: 1000 },
    { rowHeight: 40 },
  );
  assert.equal(d.load, false);
  assert.equal(d.reason, 'cooldown');
});
test('冷却过后仍在底部才再次加载', () => {
  const d = shouldLoad(
    { loading: false, hasMore: true, now: 200, lastFinishAt: 50, renderMsPerScreen: 120 },
    { scrollTop: 950, clientHeight: 100, scrollHeight: 1000 },
    { rowHeight: 40 },
  );
  assert.equal(d.load, true);
});
test('没有更多时不再加载', () => {
  const d = shouldLoad(
    { loading: false, hasMore: false, now: 999, renderMsPerScreen: 0 },
    { scrollTop: 950, clientHeight: 100, scrollHeight: 1000 },
    { rowHeight: 40 },
  );
  assert.equal(d.load, false);
  assert.equal(d.reason, 'no-more');
});
test('状态机整轮：请求-快速返回-冷却-再请求', () => {
  let t = 0;
  const loader = createInfiniteLoader({ rowHeight: 40, now: () => t });
  const bottom = { scrollTop: 950, clientHeight: 100, scrollHeight: 1000 };
  assert.equal(loader.maybeLoad(bottom, t).load, true);
  t = 30; // 请求很快返回，渲染一屏耗时 120ms
  assert.equal(loader.finish(t, 120), true);
  assert.equal(loader.maybeLoad(bottom, t).reason, 'cooldown');
  t = 149;
  assert.equal(loader.maybeLoad(bottom, t).reason, 'cooldown');
  t = 150;
  assert.equal(loader.maybeLoad(bottom, t).load, true);
  assert.equal(loader.count, 1);
});
test('check 只读，不改变 loading 状态', () => {
  let t = 0;
  const loader = createInfiniteLoader({ rowHeight: 40, now: () => t });
  const bottom = { scrollTop: 950, clientHeight: 100, scrollHeight: 1000 };
  assert.equal(loader.check(bottom, t).load, true);
  assert.equal(loader.loading, false);
  loader.maybeLoad(bottom, t);
  assert.equal(loader.loading, true);
});
test('反例：程序触发的滚动同样走判定，不依赖用户滚动事件', () => {
  let t = 0;
  const loader = createInfiniteLoader({ rowHeight: 40, now: () => t });
  // scrollTo 恢复定位后直接拿当前指标判定，无需任何 scroll 事件
  const restored = { scrollTop: 960, clientHeight: 100, scrollHeight: 1000 };
  assert.equal(loader.maybeLoad(restored, t).load, true);
});
test('同串滚动重放两次，加载次数相同', () => {
  const events = [
    { t: 0, m: { scrollTop: 850, clientHeight: 100, scrollHeight: 1000 }, finish: null },
    { t: 5, m: { scrollTop: 950, clientHeight: 100, scrollHeight: 1000 }, finish: null },
    { t: 30, m: null, finish: 120 },
    { t: 31, m: { scrollTop: 950, clientHeight: 100, scrollHeight: 1100 }, finish: null },
    { t: 160, m: { scrollTop: 1050, clientHeight: 100, scrollHeight: 1100 }, finish: null },
  ];
  const run = () => {
    const loader = createInfiniteLoader({ rowHeight: 40, now: (v) => v });
    for (const e of events) {
      if (e.m) loader.maybeLoad(e.m, e.t);
      if (e.finish !== null) loader.finish(e.t, e.finish);
    }
    return loader.count;
  };
  assert.equal(run(), run());
});

// —— 修复三：位置与数据一起恢复 ——
test('目标区间落在第二页', () => {
  assert.deepEqual(pagesCovering(550, 100, 50, 10), [1]);
});
test('目标区间跨页', () => {
  assert.deepEqual(pagesCovering(450, 200, 50, 10), [0, 1]);
});
test('缓存覆盖目标区间：用缓存先补数据再恢复位置，不渲染空白', () => {
  const plan = restorePlan({
    desired: 550, viewportH: 100, rowHeight: 50, pageSize: 10, cachedPages: [0, 1],
  });
  assert.deepEqual(plan, { mode: 'cache', fetchPages: [], restoreScroll: 550, renderBlank: false });
});
test('只拉了第一页就返回：先补缺失页，数据到位前不渲染', () => {
  const plan = restorePlan({
    desired: 550, viewportH: 100, rowHeight: 50, pageSize: 10, cachedPages: [0],
  });
  assert.equal(plan.mode, 'fetch');
  assert.deepEqual(plan.fetchPages, [1]);
  assert.equal(plan.renderBlank, false);
  assert.equal(plan.restoreScroll, 550);
});
test('默认恢复策略就是位置数据一起恢复', () => {
  assert.equal(RESTORE_STRATEGY, 'together');
});
test('锚点兜底：定位到不超过目标的最近已缓存页', () => {
  assert.deepEqual(nearestRestorable(1200, 50, 10, [0, 2]), { page: 2, scrollTop: 1000 });
  assert.equal(nearestRestorable(1200, 50, 10, []), null);
});

// —— 方案对照：无限滚动 vs 分页按钮，按流畅度与可控性排序 ——
test('两种方案各有流畅度和可控性分', () => {
  assert.ok(STRATEGY_SCORES['infinite-scroll'].fluency > STRATEGY_SCORES.pagination.fluency);
  assert.ok(STRATEGY_SCORES.pagination.control > STRATEGY_SCORES['infinite-scroll'].control);
});
test('等权排序选出第一名', () => {
  const ranked = rankStrategies();
  assert.equal(ranked[0].name, 'infinite-scroll');
  assert.equal(ranked.length, 2);
  assert.ok(ranked[0].score >= ranked[1].score);
});
test('偏向可控性时分页按钮反超', () => {
  const ranked = rankStrategies(STRATEGY_SCORES, { weights: { fluency: 1, control: 2 } });
  assert.equal(ranked[0].name, 'pagination');
});
