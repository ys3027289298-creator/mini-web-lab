
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MIN_VISIBLE_MS,
  SLOW_MS,
  MAX_ROWS,
  visibleDuration,
  timeline,
  shouldShow,
  shape,
  blockHeight,
  reservedHeight,
  chooseStrategy,
} from '../src/skeleton.mjs';

test('可见时长取加载时长与最短时长的较大值', () => {
  assert.equal(visibleDuration(200), 300);
  assert.equal(visibleDuration(500), 500);
  assert.equal(visibleDuration(200, { minMs: 250 }), 250);
});

test('最短展示时长落在 200~300ms 的人眼感知区间', () => {
  assert.ok(MIN_VISIBLE_MS >= 200 && MIN_VISIBLE_MS <= 300);
});

test('慢加载才显示骨架', () => {
  assert.deepEqual(shouldShow({ estimatedMs: 400 }), { show: true, reason: 'slow' });
});

test('预计很快就不显示，避免骨架闪一下', () => {
  assert.deepEqual(shouldShow({ estimatedMs: 100 }), { show: false, reason: 'too_fast' });
});

test('缓存命中直接渲染，不看是否发起了请求', () => {
  assert.deepEqual(shouldShow({ estimatedMs: 800, cacheHit: true }), { show: false, reason: 'cache_hit' });
});

test('慢加载阈值依据缓存判定，取 200~300ms 量级', () => {
  assert.ok(SLOW_MS >= 200 && SLOW_MS <= 300);
});

test('时序：数据先回来也要等够最短展示时间再撤骨架', () => {
  const t = timeline({ startAt: 0, loadMs: 250 });
  assert.equal(t.show.show, true);
  assert.equal(t.readyAt, 250);
  assert.equal(t.hideAt, 300);
  assert.equal(t.visibleMs, 300);
});

test('时序：恰好等于阈值不算超过，不显示骨架', () => {
  const t = timeline({ startAt: 0, loadMs: SLOW_MS });
  assert.equal(t.show.show, false);
  assert.equal(t.show.reason, 'too_fast');
});

test('时序：慢加载的可见时长就是加载时长', () => {
  const t = timeline({ startAt: 1000, loadMs: 600 });
  assert.equal(t.hideAt, 1600);
  assert.equal(t.visibleMs, 600);
});

test('时序：缓存命中不显示骨架，就绪即撤离', () => {
  const t = timeline({ startAt: 0, loadMs: 5, cacheHit: true });
  assert.equal(t.show.show, false);
  assert.equal(t.hideAt, 300);
});

test('同一次加载重放两次得到同样的可见时长', () => {
  const args = { startAt: 500, loadMs: 240, minMs: 280, slowMs: 220 };
  const a = timeline(args);
  const b = timeline({ ...args });
  assert.deepEqual(a, b);
  assert.equal(a.visibleMs, b.visibleMs);
});

test('形状默认按常见条数给三行', () => {
  assert.equal(shape().rows, 3);
});

test('形状按列表常见条数预估块数', () => {
  assert.equal(shape({ typicalRows: 5 }).rows, 5);
});

test('块数有上限，封顶后比例小于一', () => {
  const s = shape({ typicalRows: 100 });
  assert.equal(s.rows, MAX_ROWS);
  assert.ok(s.ratio < 1);
  assert.equal(s.ratio, 0.1);
});

test('上限取常见首屏量级', () => {
  assert.ok(MAX_ROWS >= 5 && MAX_ROWS <= 20);
});

test('块高度按真实行高和间距算', () => {
  assert.equal(blockHeight(20, { lines: 3, gap: 8 }), 76);
});

test('单行高度就是行高，没有间距', () => {
  assert.equal(blockHeight(20, { lines: 1, gap: 8 }), 20);
});

test('固定高度的反例：不同行高算出的骨架高度不同，不能拍死一个值', () => {
  assert.notEqual(blockHeight(24), blockHeight(16));
});

test('预留高度至少等于骨架自身高度', () => {
  const h = reservedHeight({ rows: 3, lineHeight: 20 });
  assert.equal(h, 3 * 20 + 2 * 12);
});

test('视口更高时预留视口高度，防止滚动条出现又消失', () => {
  const h = reservedHeight({ rows: 2, lineHeight: 20, viewportHeight: 800 });
  assert.equal(h, 800);
});

test('方案排序：跳动幅度优先，其次感知速度', () => {
  const ranked = chooseStrategy([
    { type: 'skeleton', loadMs: 400, skeletonHeight: 600, contentHeight: 560 },
    { type: 'spinner', loadMs: 400 },
  ]);
  assert.equal(ranked[0].type, 'spinner');
  assert.equal(ranked[0].jumpPx, 0);
});

test('跳动相当时感知更快的排前面', () => {
  const ranked = chooseStrategy([
    { type: 'spinner', loadMs: 500 },
    { type: 'spinner', loadMs: 300 },
  ]);
  assert.equal(ranked[0].loadMs, 300);
});

test('骨架方案的感知时长同样满足最短展示规则', () => {
  const ranked = chooseStrategy([{ type: 'skeleton', loadMs: 150, skeletonHeight: 400, contentHeight: 400 }]);
  assert.equal(ranked[0].perceivedMs, MIN_VISIBLE_MS);
  assert.equal(ranked[0].jumpPx, 0);
});

test('排序结果确定：同样输入重放次序不变', () => {
  const input = [
    { type: 'spinner', loadMs: 400 },
    { type: 'skeleton', loadMs: 400, skeletonHeight: 300, contentHeight: 300 },
  ];
  assert.deepEqual(chooseStrategy(input).map((c) => c.type), chooseStrategy([...input]).map((c) => c.type));
});
