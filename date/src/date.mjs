
// 日期选择：区间生成、边界校验、格式化、工作日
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
