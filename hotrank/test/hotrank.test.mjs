
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  HOUR_MS,
  WEEK_MS,
  aggregate,
  rankByCounts,
  rank,
  realtimeRank,
  weeklyRank,
} from '../src/hotrank.mjs';

const now = 1_000_000;
const tags = [
  { id: 'old-hot' },   // 上周火，最近一小时没人点
  { id: 'rising' },     // 最近一小时火起来的
  { id: 'steady' },
  { id: 'quiet' },
];
const click = (id, ts) => ({ id, ts });

const events = [
  // old-hot 的点击在三天前：在周窗口内、但在一小时窗口之外
  ...Array.from({ length: 6 }, (_, i) => click('old-hot', now - 3 * 24 * HOUR_MS + i)),
  // rising 在最近一小时拿到 5 次点击
  ...Array.from({ length: 5 }, (_, i) => click('rising', now - 10 * 60_000 - i)),
  click('steady', now - 5 * 60_000),
  click('steady', now - 6 * 60_000),
];

test('聚合只统计窗口内点击，窗口外不计入', () => {
  const counts = aggregate(events, { now, windowMs: HOUR_MS });
  assert.equal(counts.get('old-hot'), undefined);
  assert.equal(counts.get('rising'), 5);
  assert.equal(counts.get('steady'), 2);
});

test('实时口径下最近一小时火起来的标签排到第一', () => {
  const result = realtimeRank(tags, events, { now });
  assert.equal(result[0].id, 'rising');
  assert.equal(result[1].id, 'steady');
  // 上周火但今天没人点的标签沉到零点击区，同票按 id 兜底
  assert.deepEqual(result.map((t) => t.id).slice(2), ['old-hot', 'quiet']);
});

test('上周口径下旧热门仍然排第一，对照两种口径差异', () => {
  const result = weeklyRank(tags, events, { now });
  assert.equal(result[0].id, 'old-hot');
});

test('排序不依赖入参数组顺序：打乱后结果一致', () => {
  const shuffled = [tags[3], tags[1], tags[0], tags[2]];
  assert.deepEqual(
    realtimeRank(shuffled, events, { now }).map((t) => t.id),
    realtimeRank(tags, events, { now }).map((t) => t.id),
  );
});

test('size 限制返回数量，对应数据库按热度取前二十个', () => {
  assert.equal(rank(tags, events, { now, size: 2 }).length, 2);
});

test('零点击标签同票按 id 字典序，结果确定', () => {
  const result = rankByCounts([{ id: 'b' }, { id: 'a' }, { id: 'c' }], new Map());
  assert.deepEqual(result.map((t) => t.id), ['a', 'b', 'c']);
});

test('窗口边界：恰好落在 now 上的点击计入，早于窗口起点的不计', () => {
  const edge = [click('a', now), click('b', now - HOUR_MS - 1)];
  const counts = aggregate(edge, { now, windowMs: HOUR_MS });
  assert.equal(counts.get('a'), 1);
  assert.equal(counts.get('b'), undefined);
});

test('默认窗口就是一小时', () => {
  assert.equal(HOUR_MS, 3_600_000);
  assert.equal(WEEK_MS, 7 * 24 * HOUR_MS);
});
