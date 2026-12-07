
// 仪表盘：角度换算、区间着色、指针位置、刻度
export function angle(value, { min = 0, max = 100, start = -90, end = 90 } = {}) {
  const ratio = (Math.max(min, Math.min(max, value)) - min) / (max - min || 1);
  return start + ratio * (end - start);
}

// 区间：分段着色，边界是左闭右开，最后一段右闭
export function band(value, thresholds) {
  const t = [...thresholds].sort((a, b) => a.at - b.at);
  for (const x of t) if (value < x.at) return { tone: x.tone, at: x.at };
  return { tone: t.length ? t[t.length - 1].over : "neutral" };
}

// 指针：圆心加半径算出端点坐标
export function needle(cx, cy, radius, deg) {
  const rad = (deg - 90) * Math.PI / 180;
  return { x: cx + radius * Math.cos(rad), y: cy + radius * Math.sin(rad) };
}

// 刻度：刻度数量由弧长定出，太密会重叠
export function ticks({ start = -90, end = 90 } = {}, { maxTicks = 10 } = {}) {
  const span = end - start;
  const step = Math.max(1, Math.ceil(span / maxTicks));
  const out = [];
  for (let a = start; a <= end; a += step) out.push(a);
  return out;
}
