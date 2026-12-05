
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { active, pick, frequency, dismissed } from '../src/banner.mjs';

const DAY = 86400000;
test('未开始不展示', () => {
  assert.equal(active({ startAt: 100 }, 50).reason, 'not_started');
});
test('已结束不展示', () => {
  assert.equal(active({ endAt: 100 }, 200).reason, 'ended');
});
test('下线的不展示', () => {
  assert.equal(active({ offline: true }, 0).reason, 'offline');
});
test('在期内展示', () => {
  assert.equal(active({ startAt: 0, endAt: 100 }, 50).active, true);
});
test('取优先级最高的', () => {
  const r = pick([{ priority: 1 }, { priority: 9 }], 0);
  assert.equal(r.priority, 9);
});
test('没有符合的返回 null', () => {
  assert.equal(pick([{ offline: true }], 0), null);
});
test('频次未超可展示', () => {
  assert.equal(frequency({ shownAt: [] }).allowed, true);
});
test('频次超了不展示', () => {
  const now = 3 * DAY;
  const r = frequency({ shownAt: [now - 1000, now - 2000, now - 3000] }, { now: () => now });
  assert.equal(r.allowed, false);
});
test('窗口外的记录不算', () => {
  const now = 3 * DAY;
  const r = frequency({ shownAt: [now - 10 * DAY] }, { now: () => now });
  assert.equal(r.shown, 0);
});
test('关闭后冷却期内不再展示', () => {
  assert.equal(dismissed({ dismissedAt: 0 }, DAY), true);
});
test('冷却期过后可再展示', () => {
  assert.equal(dismissed({ dismissedAt: 0 }, 10 * DAY), false);
});
test('没关过不记忆', () => {
  assert.equal(dismissed({}, 0), false);
});
