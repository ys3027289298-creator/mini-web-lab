
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDate, format, makeRange, workdays, monthGrid } from '../src/date.mjs';

test('解析合法日期', () => {
  assert.equal(format(parseDate('2026-03-05')), '2026-03-05');
});
test('非法日期返回 null', () => {
  assert.equal(parseDate('2026-02-30'), null);
});
test('格式不对返回 null', () => {
  assert.equal(parseDate('2026/03/05'), null);
});
test('格式化补零', () => {
  assert.equal(format(new Date(Date.UTC(2026, 0, 5))), '2026-01-05');
});
test('区间天数含两端', () => {
  assert.equal(makeRange('2026-01-01', '2026-01-03').days, 3);
});
test('起晚于终返回 reversed', () => {
  assert.equal(makeRange('2026-01-05', '2026-01-01').reason, 'reversed');
});
test('非法日期报 bad_date', () => {
  assert.equal(makeRange('2026-01-01', 'x').reason, 'bad_date');
});
test('工作日跳过周末', () => {
  // 2026-01-05 周一 到 01-11 周日
  assert.equal(workdays(parseDate('2026-01-05'), parseDate('2026-01-11')), 5);
});
test('工作日排除节假日', () => {
  assert.equal(workdays(parseDate('2026-01-05'), parseDate('2026-01-06'), ['2026-01-06']), 1);
});
test('月份网格补前导空位', () => {
  const g = monthGrid(2026, 3, 1);
  assert.equal(g.filter((x) => x !== null).length, 31);
  assert.equal(g[0], null);
});
test('周日开头时补六个空位', () => {
  // 2026-02-01 是周日，以周一为周首时前面要补六天
  const g = monthGrid(2026, 2, 1);
  assert.equal(g[0], null);
  assert.equal(g[6], 1);
});
test('以周日为周首时不补空位', () => {
  const g = monthGrid(2026, 2, 0);
  assert.equal(g[0], 1);
});
