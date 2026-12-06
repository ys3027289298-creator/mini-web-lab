
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseDate, format, makeRange, workdays, monthGrid,
  isValidTimeZone, timeZoneOffsetMinutes, localMidnightToUtc,
  shiftCalendarDate, formatUtcOffset, formatInTimeZone,
  buildDateRange, rangeBadge, describeDateRange, queryDateRange,
} from '../src/date.mjs';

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

// ---------------------------------------------------------------------------
// 时区感知区间：结束日不再被当成当天零点，边界按用户时区构造
// ---------------------------------------------------------------------------

test('时区校验接受 IANA 名与 UTC，拒绝乱码', () => {
  assert.equal(isValidTimeZone('Asia/Shanghai'), true);
  assert.equal(isValidTimeZone('America/New_York'), true);
  assert.equal(isValidTimeZone('UTC'), true);
  assert.equal(isValidTimeZone('Not/AZone'), false);
  assert.equal(isValidTimeZone(''), false);
  assert.equal(isValidTimeZone(null), false);
});

test('偏移量：东八区 +480，纽约夏令时 -240、冬令时 -300', () => {
  assert.equal(timeZoneOffsetMinutes(Date.UTC(2026, 0, 6, 2), 'Asia/Shanghai'), 480);
  assert.equal(timeZoneOffsetMinutes(Date.UTC(2026, 6, 1, 12), 'America/New_York'), -240);
  assert.equal(timeZoneOffsetMinutes(Date.UTC(2026, 0, 15, 12), 'America/New_York'), -300);
  assert.equal(formatUtcOffset(480), 'UTC+08:00');
  assert.equal(formatUtcOffset(-300), 'UTC-05:00');
  assert.equal(formatUtcOffset(330), 'UTC+05:30');
});

test('东八区选 2026-01-05~01-06：边界是用户日历日的零点', () => {
  const r = buildDateRange({ start: '2026-01-05', end: '2026-01-06', tz: 'Asia/Shanghai' });
  assert.equal(r.ok, true);
  assert.equal(r.days, 2);
  assert.equal(r.tz, 'Asia/Shanghai');
  assert.equal(r.offsetMinutes, 480);
  assert.equal(r.offsetLabel, 'UTC+08:00');
  assert.equal(r.zoneLabel, 'Asia/Shanghai UTC+08:00');
  // 开始日北京 00:00 = 前一天 16:00 UTC
  assert.equal(r.lowerBound, Date.parse('2026-01-04T16:00:00.000Z'));
  // 结束日次日北京 00:00 = 2026-01-06T16:00Z，半开上界
  assert.equal(r.upperBoundExclusive, Date.parse('2026-01-06T16:00:00.000Z'));
  // 题目公式：结束日期加一天再减一毫秒
  assert.equal(r.upperBound, r.upperBoundExclusive - 1);
  assert.equal(r.upperBound, Date.parse('2026-01-06T15:59:59.999Z'));
  assert.equal(r.startLocal, '2026-01-05 00:00:00');
  assert.equal(r.endExclusiveLocal, '2026-01-07 00:00:00');
});

test('结束当天的记录全部纳入，次日凌晨的记录排除', () => {
  const records = [
    { id: 'start-boundary', ts: Date.parse('2026-01-04T16:00:00.000Z') }, // 北京 01-05 00:00
    { id: 'end-morning-10am', ts: Date.UTC(2026, 0, 6, 2, 0) },          // 北京 01-06 10:00
    { id: 'end-evening-23pm', ts: Date.UTC(2026, 0, 6, 15, 0) },         // 北京 01-06 23:00
    { id: 'end-last-ms', ts: Date.parse('2026-01-06T15:59:59.999Z') },  // 闭区间最后一毫秒
    { id: 'next-day-0030', ts: Date.UTC(2026, 0, 6, 16, 30) },           // 北京 01-07 00:30
    { id: 'before-start', ts: Date.parse('2026-01-04T15:59:59.999Z') }, // 北京 01-04 23:59:59.999
  ];
  const res = queryDateRange(records, { start: '2026-01-05', end: '2026-01-06', tz: 'Asia/Shanghai' });
  assert.equal(res.ok, true);
  assert.deepEqual(res.matched.map((x) => x.id), [
    'start-boundary', 'end-morning-10am', 'end-evening-23pm', 'end-last-ms',
  ]);
  assert.equal(res.count, 4);
  assert.equal(res.skipped, 0);
});

test('旧的错误上界（结束日 UTC 零点）会漏掉结束当天的记录', () => {
  // 复现线上 bug：旧逻辑把 end '2026-01-06' 当 2026-01-06T00:00Z 且闭区间
  const oldUpper = Date.parse('2026-01-06T00:00:00.000Z');
  const endDayRecord = Date.UTC(2026, 0, 6, 2, 0); // 北京 10:00，UTC 已是 01-06
  assert.ok(endDayRecord > oldUpper, '结束当天上午的记录被旧上界挡在外面');
  // 新区间把它算进来
  const res = queryDateRange([{ id: 'end-day', ts: endDayRecord }], {
    start: '2026-01-05', end: '2026-01-06', tz: 'Asia/Shanghai',
  });
  assert.deepEqual(res.matched.map((x) => x.id), ['end-day']);
});

test('时区来源决定边界：同一批数据换时区，历史查询结果变化', () => {
  const records = [
    // 北京 01-05 00:30 = UTC 01-04 16:30：上海区间的开头，UTC 区间的前一天
    { id: 'sh-dawn', ts: Date.parse('2026-01-04T16:30:00.000Z') },
    // UTC 01-06 23:00 = 北京 01-07 07:00：UTC 区间的结尾，上海区间的次日
    { id: 'utc-late', ts: Date.parse('2026-01-06T23:00:00.000Z') },
  ];
  const sh = queryDateRange(records, { start: '2026-01-05', end: '2026-01-06', tz: 'Asia/Shanghai' });
  const utc = queryDateRange(records, { start: '2026-01-05', end: '2026-01-06', tz: 'UTC' });
  assert.deepEqual(sh.matched.map((x) => x.id), ['sh-dawn']);
  assert.deepEqual(utc.matched.map((x) => x.id), ['utc-late']);
  assert.equal(utc.range.offsetMinutes, 0);
  assert.equal(utc.range.offsetLabel, 'UTC+00:00');
});

test('不传 tz 时显式按 UTC 并标注，不偷偷用服务器时区', () => {
  const r = buildDateRange({ start: '2026-01-05', end: '2026-01-05' });
  assert.equal(r.ok, true);
  assert.equal(r.tz, 'UTC');
  assert.equal(r.lowerBound, Date.parse('2026-01-05T00:00:00.000Z'));
  assert.equal(r.upperBoundExclusive, Date.parse('2026-01-06T00:00:00.000Z'));
});

test('非法时区返回 bad_tz；日期错误与倒置沿用原有 reason', () => {
  assert.deepEqual(buildDateRange({ start: '2026-01-01', end: '2026-01-02', tz: 'Mars/Olympus' }),
    { ok: false, reason: 'bad_tz' });
  assert.equal(buildDateRange({ start: '2026-02-30', end: '2026-03-01', tz: 'UTC' }).reason, 'bad_date');
  assert.equal(buildDateRange({ start: '2026-01-05', end: '2026-01-01', tz: 'UTC' }).reason, 'reversed');
  const q = queryDateRange([], { start: 'x', end: '2026-01-01' });
  assert.equal(q.ok, false);
  assert.equal(q.reason, 'bad_date');
});

test('夏令时当天的用户日不是 24 小时：秋令回退 25h、春令前跳 23h', () => {
  // 2026-11-01 是纽约秋令结束（02:00 EDT -> 01:00 EST），当天当地日长 25 小时
  const fall = buildDateRange({ start: '2026-11-01', end: '2026-11-01', tz: 'America/New_York' });
  assert.equal(fall.lowerBound, Date.parse('2026-11-01T04:00:00.000Z')); // 午夜仍是 EDT(-4)
  assert.equal(fall.upperBoundExclusive, Date.parse('2026-11-02T05:00:00.000Z')); // 次日午夜 EST(-5)
  assert.equal(fall.upperBoundExclusive - fall.lowerBound, 25 * 3600000);
  // 2026-03-08 是纽约春令开始（02:00 EST -> 03:00 EDT），当天当地日长 23 小时
  const spring = buildDateRange({ start: '2026-03-08', end: '2026-03-08', tz: 'America/New_York' });
  assert.equal(spring.lowerBound, Date.parse('2026-03-08T05:00:00.000Z')); // 午夜 EST(-5)
  assert.equal(spring.upperBoundExclusive, Date.parse('2026-03-09T04:00:00.000Z')); // 次日午夜 EDT(-4)
  assert.equal(spring.upperBoundExclusive - spring.lowerBound, 23 * 3600000);
});

test('展示转换与标注文案带时区', () => {
  assert.equal(formatInTimeZone(Date.UTC(2026, 0, 6, 15, 59, 59), 'Asia/Shanghai'),
    '2026-01-06 23:59:59');
  assert.equal(formatInTimeZone('2026-01-06T16:00:00.000Z', 'Asia/Shanghai'),
    '2026-01-07 00:00:00');
  const r = buildDateRange({ start: '2026-01-05', end: '2026-01-06', tz: 'Asia/Shanghai' });
  assert.equal(rangeBadge(r), '2026-01-05 ~ 2026-01-06 · Asia/Shanghai UTC+08:00');
  const text = describeDateRange(r);
  assert.match(text, /Asia\/Shanghai UTC\+08:00/);
  assert.match(text, /2026-01-04T16:00:00\.000Z/);
  assert.match(text, /2026-01-06T15:59:59\.999Z/);
  assert.equal(rangeBadge({ ok: false }), '');
  assert.equal(formatInTimeZone(null, 'UTC'), null);
});

test('记录时间支持 Date、epoch 毫秒、ISO 字符串，非法值计入 skipped', () => {
  const records = [
    { id: 'date-obj', ts: new Date(Date.parse('2026-01-05T01:00:00.000Z')) },
    { id: 'epoch', ts: Date.parse('2026-01-05T02:00:00.000Z') },
    { id: 'iso', ts: '2026-01-05T03:00:00.000Z' },
    { id: 'raw-number', ts: Date.parse('2026-01-05T04:00:00.000Z') },
    { id: 'bad', ts: 'not-a-time' },
    { id: 'missing' },
  ];
  const res = queryDateRange(records, { start: '2026-01-05', end: '2026-01-05', tz: 'UTC' });
  assert.deepEqual(res.matched.map((x) => x.id), ['date-obj', 'epoch', 'iso', 'raw-number']);
  assert.equal(res.skipped, 2);
  // 也支持直接传时间值数组
  const raw = queryDateRange([Date.UTC(2026, 0, 5, 12)], { start: '2026-01-05', end: '2026-01-05' });
  assert.equal(raw.count, 1);
});

test('确定性：同一份数据重放两次，区间与匹配结果逐字段相同', () => {
  const records = [
    { id: 'a', ts: Date.UTC(2026, 0, 5, 1) },
    { id: 'b', ts: Date.UTC(2026, 0, 6, 23) },
    { id: 'c', ts: Date.UTC(2026, 0, 7, 0) },
  ];
  const params = { start: '2026-01-05', end: '2026-01-06', tz: 'Asia/Shanghai' };
  const first = queryDateRange(records, params);
  const second = queryDateRange(records, params);
  assert.deepEqual(second.range, first.range);
  assert.deepEqual(second.matched, first.matched);
  assert.equal(JSON.stringify(second), JSON.stringify(first));
  // 边界函数本身重复调用也一致
  assert.equal(localMidnightToUtc('2026-01-05', 'Asia/Shanghai'),
    localMidnightToUtc('2026-01-05', 'Asia/Shanghai'));
  assert.equal(shiftCalendarDate('2026-02-28', 1), '2026-03-01');
  assert.equal(shiftCalendarDate('2024-02-28', 1), '2024-02-29'); // 闰年
});
