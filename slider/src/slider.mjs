
// 滑块：步进对齐、边界、双端、拖拽位置
export function snap(value, { min = 0, max = 100, step = 1 } = {}) {
  const v = Math.max(min, Math.min(max, value));
  const n = Math.round((v - min) / step) * step + min;
  return Math.round(Math.min(max, Math.max(min, n)) * 1e6) / 1e6;
}

// 双端：两个手柄不能交叉，交叉时按谁在动决定谁让位
export function clampRange(values, moved, { min = 0, max = 100 } = {}) {
  const [a, b] = values;
  if (moved === "low") return [Math.min(a, b), b];
  return [a, Math.max(a, b)];
}

// 位置：值到像素的换算，要扣掉手柄自身的宽度，否则两端会露出去
export function position(value, { min = 0, max = 100 } = {}, track, handle) {
  const ratio = (value - min) / (max - min || 1);
  return Math.round(ratio * (track - handle));
}

// 拖拽：从像素反算值，并把越界的夹回范围内
export function fromPixels(px, { min = 0, max = 100, track = 300, handle = 20, step = 1 } = {}) {
  const usable = track - handle;
  const ratio = usable <= 0 ? 0 : Math.max(0, Math.min(1, (px - handle / 2) / usable));
  return snap(min + ratio * (max - min), { min, max, step });
}
