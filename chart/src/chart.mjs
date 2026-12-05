
// 图表：刻度计算、坐标映射、数据裁剪、空态
export function ticks(min, max, count = 5) {
  if (max <= min || count <= 0) return [];
  const span = max - min;
  const raw = span / count;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag;
  const start = Math.ceil(min / step) * step;
  const out = [];
  for (let v = start; v <= max + 1e-9; v += step) out.push(Math.round(v * 1e6) / 1e6);
  return out;
}

// 坐标映射：值域到像素域，注意 y 轴是反的
export function scaleY(v, { min, max, height }) {
  if (max <= min) return 0;
  return height - ((v - min) / (max - min)) * height;
}

export function scaleX(i, { n, width }) {
  if (n <= 1) return 0;
  return (i / (n - 1)) * width;
}

// 裁剪：数据点太多时下采样，保留极值以免图形失真
export function downsample(points, maxPoints) {
  if (!(maxPoints > 0) || points.length <= maxPoints) return [...points];
  const bucket = points.length / maxPoints;
  const out = [];
  for (let i = 0; i < maxPoints; i++) {
    const s = Math.floor(i * bucket), e = Math.floor((i + 1) * bucket);
    const slice = points.slice(s, Math.max(e, s + 1));
    if (!slice.length) continue;
    out.push(slice.reduce((a, b) => (b.v > a.v ? b : a)));
  }
  return out;
}
