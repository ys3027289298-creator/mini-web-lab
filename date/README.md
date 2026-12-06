# date

日期选择模块：日历日期解析、区间天数、工作日、月份网格，以及时区感知的查询区间。
`node --test` 跑全部自检（仓库根目录执行 `npm test` 会跑所有模块的测试）。

## 这次修的问题

日期选择器只提交「年月日」，没有时分秒。旧查询把结束日期直接当成那一天的 00:00，
结束当天的记录全部落在上界之外，用户看到「今天的数据没有」。

边界的正确写法（`buildDateRange`）：

```
lowerBound          = 开始日在用户时区的 00:00  -> UTC 瞬间（含）
upperBoundExclusive = 结束日次日在用户时区的 00:00 -> UTC 瞬间（不含）
upperBound          = upperBoundExclusive - 1 毫秒
```

即题目里的式子：查询上界等于结束日期加一天再减一毫秒。过滤记录时统一用半开区间
`[lowerBound, upperBoundExclusive)`，`upperBound` 留给需要闭区间的调用方。

## 三个必须说清的点

1. 区间的边界：按用户时区的日历日构造，不是对 UTC 午夜固定加 86400000。
   跨夏令时的一天可能是 23 或 25 小时，`localMidnightToUtc` 用 Intl 偏移迭代求解。
   例：用户在东八区（`Asia/Shanghai`，UTC+08:00）选 2026-01-05 至 2026-01-06，
   边界是 `[2026-01-04T16:00:00.000Z, 2026-01-06T16:00:00.000Z)`，
   闭区间上界 `2026-01-06T15:59:59.999Z`。当天 23:00（北京时间）的记录在内，
   次日 00:30（北京时间）的记录在外。

2. 时区的来源：时区由「用户所在区域」决定，作为显式参数 `tz`（IANA 名，如
   `Asia/Shanghai`）从前端/账户设置一路传到查询层；服务端不使用自己的默认时区。
   函数不读时钟、不读 `resolvedOptions()`，所以同一参数在任何机器上结果相同。
   用户切换时区后重查历史，数字会按新时区重新圈定——这是预期行为；
   `queryDateRange(records, { start, end, tz })` 直接体现这一点。

3. 展示的标注：区间结果带 `zoneLabel`（如 `Asia/Shanghai UTC+08:00`）、
   `offsetLabel`、当地时间起止和 ISO UTC 边界。界面展示区间数字时用 `rangeBadge`
   或 `describeDateRange` 附上时区标注，让用户能看到「这个数字是按哪个时区算的」。

## 存储口径的取舍

两种对照方案各按直观性、正确性打一次分（5 分制），再排序：

| 方案 | 直观性 | 正确性 | 主要问题 |
| --- | --- | --- | --- |
| 存本地墙上时间（`2026-01-06 10:00:00` 不带时区） | 5：看到的就是用户日历上的时间 | 2：跨时区、夏令时、迁移后含义歧义，无法唯一还原瞬间 | 同一串时间在不同时区代表不同时刻 |
| 存时间戳（UTC epoch 毫秒或带 `Z` 的 ISO-8601） | 3：展示时必须转换 | 5：一个瞬间唯一对应一个值，排序、比较、重放都无歧义 | 展示层要按用户时区转换（本模块的 `formatInTimeZone` 负责） |

按「正确性优先、直观性可由展示层补回」排序，选**存时间戳（UTC）**：存储与比较用 UTC
瞬间，圈边界和展示用用户时区，两边共用同一个 `tz` 参数。反例是全部按 UTC 圈日：
东八区用户凌晨 00:30 的订单在 UTC 是前一天 16:30，按 UTC 日期归组就会跑到「昨天」，
而晚上 23:30 的订单（UTC 15:30）又落在 UTC 当天，用户看到的日期和自己的日历错位。

## 确定性

`buildDateRange`、`queryDateRange` 都是纯函数：输入只有日期字符串、时区和记录数据，
不调用 `Date.now()`，不依赖进程时区。同一份数据、同一组参数重放两次，
返回的边界和匹配结果逐字段相同（测试里有双次调用深比较，另有两个独立进程重放比对）。

## API

- `parseDate(s)` / `format(d)`：`YYYY-MM-DD` 解析与 UTC 格式化（原有）。
- `makeRange(start, end)`：日历区间天数与校验（原有，UTC 日历口径）。
- `workdays(a, b, holidays)` / `monthGrid(year, month, weekStart)`（原有）。
- `isValidTimeZone(tz)`：IANA 时区校验。
- `timeZoneOffsetMinutes(epochMs, tz)`：指定瞬间在该时区的偏移分钟。
- `localMidnightToUtc(dateStr, tz)`：某时区日历日零点对应的 UTC 瞬间。
- `shiftCalendarDate(dateStr, n)`：日历日加减。
- `formatUtcOffset(minutes)` / `formatInTimeZone(input, tz)`：偏移与当地时间格式化。
- `buildDateRange({ start, end, tz })`：返回边界、偏移、标注；非法输入返回
  `{ ok:false, reason:'bad_date'|'reversed'|'bad_tz' }`。
- `rangeBadge(range)` / `describeDateRange(range)`：时区标注文案。
- `queryDateRange(records, { start, end, tz, field })`：按半开区间过滤记录，
  返回 `{ ok, range, matched, count, skipped }`。
