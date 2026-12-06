
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  sort,
  groupByDay,
  collapse,
  visibleWindow,
  dedupeById,
  aggregateByDay,
  formatDisplayTime,
  withDisplayTime,
  exportTimeline,
} from '../src/timeline.mjs';

const ev = [{ at: 100, source: 'a' }, { at: 300, source: 'b' }, { at: 200, source: 'a' }];
test('默认倒序', () => {
  assert.deepEqual(sort(ev).map((e) => e.at), [300, 200, 100]);
});
test('可正序', () => {
  assert.deepEqual(sort(ev, { desc: false }).map((e) => e.at), [100, 200, 300]);
});
test('按天分组', () => {
  const g = groupByDay([{ at: Date.UTC(2026, 0, 1, 10) }, { at: Date.UTC(2026, 0, 2, 10) }]);
  assert.equal(g.length, 2);
});
test('同一天归一 组', () => {
  const g = groupByDay([{ at: Date.UTC(2026, 0, 1, 10) }, { at: Date.UTC(2026, 0, 1, 20) }]);
  assert.equal(g[0].items.length, 2);
});
test('短时间内同源折叠', () => {
  const r = collapse([{ at: 0, source: 'a' }, { at: 1000, source: 'a' }]);
  assert.equal(r.length, 1);
});
test('折叠后计数', () => {
  const r = collapse([{ at: 0, source: 'a' }, { at: 1000, source: 'a' }]);
  assert.equal(r[0].count, 2);
});
test('超过窗口不折叠', () => {
  const r = collapse([{ at: 0, source: 'a' }, { at: 999999, source: 'a' }]);
  assert.equal(r.length, 2);
});
test('不同来源不折叠', () => {
  const r = collapse([{ at: 0, source: 'a' }, { at: 100, source: 'b' }]);
  assert.equal(r.length, 2);
});
test('可见窗口起点有缓冲', () => {
  assert.equal(visibleWindow(new Array(100), 500, 300, 50).start, 7);
});
test('可见窗口不越界', () => {
  const w = visibleWindow(new Array(100), 0, 300, 50);
  assert.equal(w.start, 0);
});
test('可见窗口内容长度合理', () => {
  const w = visibleWindow(new Array(100), 500, 300, 50);
  assert.ok(w.items.length > 0 && w.items.length < 100);
});

// 合规审计回归：某笔交易的全链路操作记录，缺三步直接判不通过。
// 六个事件里有四次同类型操作，旧聚合按操作类型分组、每组只留第一条，正好丢掉三步。
const trail = [
  { id: 'e1', type: 'create', at: Date.UTC(2026, 11, 7, 9, 0, 0, 100) },
  { id: 'e2', type: 'approve', at: Date.UTC(2026, 11, 7, 9, 0, 0, 250) },
  { id: 'e3', type: 'approve', at: Date.UTC(2026, 11, 7, 9, 0, 0, 400) },
  { id: 'e4', type: 'approve', at: Date.UTC(2026, 11, 7, 9, 0, 0, 700) },
  { id: 'e5', type: 'approve', at: Date.UTC(2026, 11, 7, 9, 0, 1, 50) },
  { id: 'e6', type: 'archive', at: Date.UTC(2026, 11, 7, 9, 0, 1, 900) },
];

test('反例：按操作类型去重会丢掉同类型的后续操作', () => {
  const firstByType = new Map();
  for (const e of trail) if (!firstByType.has(e.type)) firstByType.set(e.type, e);
  assert.equal(firstByType.size, 3);
  assert.notEqual(firstByType.size, trail.length);
});

test('按事件标识去重：不同 id 的同类型操作全部保留', () => {
  const out = dedupeById(trail);
  assert.equal(out.length, trail.length);
  assert.deepEqual(out.map((e) => e.id), trail.map((e) => e.id));
});

test('按事件标识去重：同 id 重放才算重复', () => {
  const replayed = [...trail, { ...trail[0] }];
  assert.equal(dedupeById(replayed).length, trail.length);
});

test('按天聚合满足条数不变式：时间线条数等于原始事件数', () => {
  const groups = aggregateByDay(trail);
  const count = groups.reduce((n, g) => n + g.items.length, 0);
  assert.equal(count, trail.length);
});

test('展示时间格式化会截掉毫秒', () => {
  const at = Date.UTC(2026, 11, 7, 9, 0, 0, 750);
  assert.equal(formatDisplayTime(at), '2026-12-07 09:00:00');
});

test('反例：按格式化后的展示时间排序，同一秒内的事件顺序无法还原', () => {
  // 同一秒内的四个事件，输入顺序已经被打乱（模拟分页/合并后的到达顺序）
  const sameSecond = [trail[3], trail[1], trail[2], trail[0]];
  const byDisplay = sameSecond
    .map((e) => ({ ...e, displayAt: formatDisplayTime(e.at) }))
    .sort((a, b) => new Date(a.displayAt) - new Date(b.displayAt));
  // 展示时间全部相等，排序等于没排，乱序原样保留
  assert.deepEqual(byDisplay.map((e) => e.id), ['e4', 'e2', 'e3', 'e1']);
  // 对照：原始时间戳排序能还原真实先后
  assert.deepEqual(sort(sameSecond, { desc: false }).map((e) => e.id), ['e1', 'e2', 'e3', 'e4']);
});

test('按原始时间戳排序，同秒事件保持真实先后', () => {
  const out = sort(trail, { desc: false });
  assert.deepEqual(out.map((e) => e.id), ['e1', 'e2', 'e3', 'e4', 'e5', 'e6']);
});

test('withDisplayTime 只加展示字段，原始时间戳原样保留', () => {
  const out = withDisplayTime(sort(trail, { desc: false }));
  assert.equal(out[0].at, trail[0].at);
  assert.equal(out[0].displayAt, '2026-12-07 09:00:00');
  assert.equal(out[0].at % 1000, 100);
});

test('全量导出按筛选条件重新查询，不复用页面已加载的数据', async () => {
  const pageLoaded = trail.slice(0, 2); // 无限滚动只加载了前两条
  const query = async (filters) =>
    trail.filter((e) => e.at >= filters.from && e.at <= filters.to);
  const filters = {
    from: Date.UTC(2026, 11, 7, 0),
    to: Date.UTC(2026, 11, 7, 23, 59, 59, 999),
  };
  const result = await exportTimeline(query, filters);
  assert.ok(result.total > pageLoaded.length);
  assert.equal(result.total, trail.length);
  assert.equal(result.items.length, trail.length);
  // 条数由查询结果集大小定出，且按原始时间戳正序、带展示时间
  assert.deepEqual(result.items.map((e) => e.id), ['e1', 'e2', 'e3', 'e4', 'e5', 'e6']);
  assert.ok(result.items.every((e) => typeof e.displayAt === 'string'));
});

test('全量导出要求明确的时间范围，页面滚动式的无界范围直接拒绝', async () => {
  const query = async () => trail;
  await assert.rejects(() => exportTimeline(query, { from: null, to: null }), /时间范围/);
  await assert.rejects(
    () => exportTimeline(query, { from: 200, to: 100 }),
    /时间范围/,
  );
});

test('全量导出也按事件标识去重，重放不会放大条数', async () => {
  const query = async () => [...trail, { ...trail[0] }];
  const filters = { from: 0, to: Date.UTC(2026, 11, 8) };
  const result = await exportTimeline(query, filters);
  assert.equal(result.total, trail.length);
});
