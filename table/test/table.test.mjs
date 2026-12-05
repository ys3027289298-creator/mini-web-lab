
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sortRows, toggleAll, pageState, layout, groupBy } from '../src/table.mjs';

const rows = [{ v: 3 }, { v: 1 }, { v: 2 }];
test('升序', () => {
  assert.deepEqual(sortRows(rows, 'v').map((r) => r.v), [1, 2, 3]);
});
test('降序', () => {
  assert.deepEqual(sortRows(rows, 'v', 'desc').map((r) => r.v), [3, 2, 1]);
});
test('空值排最后', () => {
  const r = sortRows([{ v: null }, { v: 1 }], 'v');
  assert.equal(r[1].v, null);
});
test('不修改原数组', () => {
  const a = [...rows];
  sortRows(a, 'v');
  assert.equal(a[0].v, 3);
});
test('全选当前页', () => {
  const s = toggleAll(new Set(), [1, 2], true);
  assert.deepEqual([...s].sort(), [1, 2]);
});
test('取消当前页', () => {
  const s = toggleAll(new Set([1, 2, 3]), [1, 2], false);
  assert.deepEqual([...s], [3]);
});
test('全选状态', () => {
  assert.equal(pageState(new Set([1, 2]), [1, 2]), 'all');
});
test('半选状态', () => {
  assert.equal(pageState(new Set([1]), [1, 2]), 'partial');
});
test('未选状态', () => {
  assert.equal(pageState(new Set(), [1, 2]), 'none');
});
test('固定列宽度', () => {
  const r = layout(1000, [{ width: 100, fixed: 'left' }, { width: 50, fixed: 'right' }, { width: 200 }]);
  assert.deepEqual(r, { left: 100, right: 50, rest: 850 });
});
test('宽度不足时剩余为 0', () => {
  assert.equal(layout(100, [{ width: 200, fixed: 'left' }]).rest, 0);
});
test('分组保持顺序', () => {
  const g = groupBy([{ k: 'a' }, { k: 'b' }, { k: 'a' }], 'k');
  assert.equal(g[0].rows.length, 2);
});
