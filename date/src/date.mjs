
// 日期选择：区间生成、边界校验、格式化、工作日
//
// 两套口径并存，别混用：
// 1. parseDate/format/makeRange/workdays/monthGrid 只处理“年月日”，按 UTC 日历日算，
//    适合日历格、工作日这类不涉及具体时刻的功能。
// 2. buildDateRange/queryDateRange 处理真实记录的查询区间：日期边界按“用户所在区域”
//    的时区解释，记录时间按 UTC 时间戳比较，展示再转回同一时区。时区由调用方显式传入，
//    不读服务器默认时区，保证同一份数据在任何机器上重放结果一致。

export const MS_PER_MINUTE = 60000;
export const MS_PER_HOUR = 3600000;
export const MS_PER_DAY = 86400000;

export function parseDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s ?? ''));
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) return null;
  return d;
}

export function format(d) {
  if (!(d instanceof Date) || Number.isNaN(d.getTime())) return null;
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
}

// 区间：起点不能晚于终点，且两端都必须是合法日期
export function makeRange(start, end) {
  const a = parseDate(start), b = parseDate(end);
  if (!a || !b) return { ok: false, reason: 'bad_date' };
  if (a > b) return { ok: false, reason: 'reversed' };
  return { ok: true, days: Math.round((b - a) / 86400000) + 1 };
}

// 工作日：跳过周六周日，节假日要外部传入
export function workdays(a, b, holidays = []) {
  const set = new Set(holidays);
  let n = 0;
  for (let t = a.getTime(); t <= b.getTime(); t += 86400000) {
    const d = new Date(t);
    const w = d.getUTCDay();
    if (w === 0 || w === 6) continue;
    if (set.has(format(d))) continue;
    n++;
  }
  return n;
}

// 月份网格：前面补空格对齐星期
export function monthGrid(year, month, weekStart = 1) {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const lead = (first.getUTCDay() - weekStart + 7) % 7;
  const cells = new Array(lead).fill(null);
  for (let i = 1; i <= days; i++) cells.push(i);
  return cells;
}

// ---------------------------------------------------------------------------
// 时区感知的查询区间
//
// 最初的 bug：日期选择器只给“年月日”，查询时把结束日期直接当成那一天的 00:00
// （parseDate 得到的是 UTC 午夜），于是结束当天的记录全部落在上界之外，用户看到
// “今天的数据没有”。修法是把结束日扩成一整天：上界取“结束日期加一天再减一毫秒”。
//
// 紧接着的时区问题：“加一天”加的是哪个时区的一天？服务端按 UTC 存时间戳，若按
// 服务器时区/UTC 加，东八区用户选的“今天”在服务端可能是昨天。所以边界必须按
// 用户所在区域的 IANA 时区（如 Asia/Shanghai）构造，显示和查询用同一个 tz。
// ---------------------------------------------------------------------------

// 校验 IANA 时区名（Asia/Shanghai、America/New_York 等）；'UTC' 合法。
// 这里刻意不调用 Intl.DateTimeFormat().resolvedOptions()，服务器默认时区不参与计算。
export function isValidTimeZone(tz) {
  if (typeof tz !== 'string' || tz.trim() === '') return false;
  try {
    // 非法时区会抛 RangeError；合法时区只构造 formatter，不产生任何当前时间依赖。
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

// 统一把 Date / epoch 毫秒 / 数字 / ISO 字符串转成 epoch 毫秒；无法解析返回 null。
export function toEpochMs(value) {
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isNaN(t) ? null : t;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    // 只有日期的 'YYYY-MM-DD' 按 ES 规范解析为 UTC 午夜；带时间的 ISO 串自带偏移。
    const t = Date.parse(value);
    return Number.isNaN(t) ? null : t;
  }
  return null;
}

// 某一 UTC 瞬间在 tz 下相对 UTC 的偏移分钟数（东八区为 +480，纽约夏令时为 -240）。
// 偏移随瞬间变化（夏令时），所以必须传入边界瞬间，而不是取当前时间。
export function timeZoneOffsetMinutes(epochMs, tz) {
  const ms = toEpochMs(epochMs);
  if (ms == null) throw new TypeError('timeZoneOffsetMinutes: epochMs 必须是合法时间');
  if (!isValidTimeZone(tz)) throw new RangeError(`timeZoneOffsetMinutes: 非法时区 ${String(tz)}`);
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const parts = {};
  for (const part of fmt.formatToParts(new Date(ms))) {
    if (part.type !== 'literal') parts[part.type] = part.value;
  }
  // 个别 ICU 构建在午夜给出 hour='24'，按 0 点处理。
  const hour = Number(parts.hour) % 24;
  const wallAsUtc = Date.UTC(
    Number(parts.year), Number(parts.month) - 1, Number(parts.day),
    hour, Number(parts.minute), Number(parts.second),
  );
  return Math.round((wallAsUtc - ms) / MS_PER_MINUTE);
}

// 把“tz 日历日的 00:00:00（当地墙上时间）”换算成 UTC 瞬间（epoch 毫秒）。
// 用偏移定点迭代求解，夏令时切换当天也能拿到正确的午夜瞬间；
// 不能简单地对 UTC 午夜加 86400000，因为用户时区的一天可能是 23 或 25 小时。
export function localMidnightToUtc(dateStr, tz) {
  const d = parseDate(dateStr);
  if (!d || !isValidTimeZone(tz)) return null;
  const wallMidnightAsUtc = Date.UTC(
    d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 0, 0,
  );
  let candidate = wallMidnightAsUtc;
  for (let i = 0; i < 8; i += 1) {
    const offsetMs = timeZoneOffsetMinutes(candidate, tz) * MS_PER_MINUTE;
    const next = wallMidnightAsUtc - offsetMs;
    if (next === candidate) return candidate;
    candidate = next;
  }
  return candidate;
}

// 日历日加减 n 天，返回 'YYYY-MM-DD'。纯日历运算（UTC 日历没有夏令时），与时区无关。
export function shiftCalendarDate(dateStr, n) {
  const d = parseDate(dateStr);
  if (!d || !Number.isInteger(n)) return null;
  return format(new Date(d.getTime() + n * MS_PER_DAY));
}

// 把分钟偏移格式化成标注用的 'UTC+08:00' / 'UTC-05:00' / 'UTC+05:30'。
export function formatUtcOffset(offsetMinutes) {
  const sign = offsetMinutes < 0 ? '-' : '+';
  const abs = Math.abs(Math.trunc(offsetMinutes));
  const hh = String(Math.floor(abs / 60)).padStart(2, '0');
  const mm = String(abs % 60).padStart(2, '0');
  return `UTC${sign}${hh}:${mm}`;
}

// 把 UTC 瞬间按 tz 格式化为 'YYYY-MM-DD HH:mm:ss'，供展示层使用。
// 查询与展示共用同一个 tz，用户看到的日期就是圈区间用的日期。
export function formatInTimeZone(input, tz) {
  const ms = toEpochMs(input);
  if (ms == null || !isValidTimeZone(tz)) return null;
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const parts = {};
  for (const part of fmt.formatToParts(new Date(ms))) {
    if (part.type !== 'literal') parts[part.type] = part.value;
  }
  const p = (v) => String(v).padStart(2, '0');
  return `${parts.year}-${p(parts.month)}-${p(parts.day)} ${p(Number(parts.hour) % 24)}:${p(parts.minute)}:${p(parts.second)}`;
}

// 构造时区感知的日期区间。
//
// 入参 { start, end } 是用户选的年月日字符串，{ tz } 是用户所在区域的 IANA 时区，
// 由前端/账户设置显式传入（例如 'Asia/Shanghai'），不要用服务器默认值兜底。
//
// 返回的边界（都是 epoch 毫秒，按 UTC 瞬间比较）：
//   lowerBound          开始日当地 00:00 对应的 UTC 瞬间，闭；
//   upperBoundExclusive 结束日次日当地 00:00 对应的 UTC 瞬间，开；
//   upperBound          = upperBoundExclusive - 1 毫秒，即题目说的
//                       “查询上界等于结束日期加一天再减一毫秒”，闭区间上界。
// 过滤记录时统一用半开区间 [lowerBound, upperBoundExclusive)，
// 避免“减一毫秒”在毫秒精度时间戳上的边界争议；upperBound 留给需要闭区间语义的调用方。
export function buildDateRange({ start, end, tz = 'UTC' } = {}) {
  const a = parseDate(start);
  const b = parseDate(end);
  if (!a || !b) return { ok: false, reason: 'bad_date' };
  if (a > b) return { ok: false, reason: 'reversed' };
  if (!isValidTimeZone(tz)) return { ok: false, reason: 'bad_tz' };

  const lowerBound = localMidnightToUtc(start, tz);
  const nextEnd = shiftCalendarDate(end, 1);
  const upperBoundExclusive = localMidnightToUtc(nextEnd, tz);
  const upperBound = upperBoundExclusive - 1;
  const offsetMinutes = timeZoneOffsetMinutes(lowerBound, tz);

  return {
    ok: true,
    start,
    end,
    tz,
    days: Math.round((b.getTime() - a.getTime()) / MS_PER_DAY) + 1,
    offsetMinutes,
    offsetLabel: formatUtcOffset(offsetMinutes),
    zoneLabel: `${tz} ${formatUtcOffset(offsetMinutes)}`,
    lowerBound,
    upperBound,
    upperBoundExclusive,
    startLocal: formatInTimeZone(lowerBound, tz),
    endExclusiveLocal: formatInTimeZone(upperBoundExclusive, tz),
  };
}

// 紧凑标注：'2026-01-05 ~ 2026-01-06 · Asia/Shanghai UTC+08:00'。
// 界面上凡是展示区间数字的地方都应带上它，回答“这个数字是按哪个时区算的”。
export function rangeBadge(range) {
  if (!range || range.ok !== true) return '';
  return `${range.start} ~ ${range.end} · ${range.zoneLabel}`;
}

// 完整标注文案：把当地日历边界、UTC 瞬间范围和 -1ms 上界一次说清。
export function describeDateRange(range) {
  if (!range || range.ok !== true) return '';
  return [
    `区间按用户时区 ${range.zoneLabel} 计算，时区由调用方显式传入，不使用服务器默认时区；`,
    `当地时间 ${range.startLocal} 至 ${range.endExclusiveLocal}（右端不含），共 ${range.days} 个日历日；`,
    `对应 UTC 瞬间 [${new Date(range.lowerBound).toISOString()}, ${new Date(range.upperBoundExclusive).toISOString()})；`,
    `闭区间上界为结束日期加一天再减一毫秒：${new Date(range.upperBound).toISOString()}。`,
  ].join('');
}

// 用 buildDateRange 的边界过滤记录。
// records 每项可以是时间值（Date / epoch 毫秒 / ISO 字符串），
// 也可以是对象，时间字段由 field 指定（默认 'ts'）。
// 存储口径推荐 UTC 时间戳：唯一、无歧义；展示时再用 formatInTimeZone 转到用户时区。
// 纯函数：不读时钟、不读服务器时区、不改输入，同一份数据和参数重放任意次结果一致。
export function queryDateRange(records, { start, end, tz = 'UTC', field = 'ts' } = {}) {
  const range = buildDateRange({ start, end, tz });
  if (!range.ok) return range;
  const list = Array.isArray(records) ? records : [];
  const matched = [];
  let skipped = 0;
  for (const item of list) {
    const raw = item !== null && typeof item === 'object' ? item[field] : item;
    const ms = toEpochMs(raw);
    if (ms == null) {
      skipped += 1;
      continue;
    }
    if (ms >= range.lowerBound && ms < range.upperBoundExclusive) matched.push(item);
  }
  return { ok: true, range, matched, count: matched.length, skipped };
}
