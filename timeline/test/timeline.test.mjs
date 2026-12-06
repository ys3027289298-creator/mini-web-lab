
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sort, groupByDay, collapse, visibleWindow } from '../src/timeline.mjs';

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
