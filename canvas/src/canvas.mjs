
// Canvas：坐标换算、缩放、裁剪、脏矩形
export function toCanvas(clientX, clientY, rect, { dpr = 1 } = {}) {
  return {
    x: (clientX - rect.left) * (rect.width ? (rect.width / rect.width) : 1) * dpr / dpr,
    y: clientY - rect.top,
  };
}

// 缩放：保持纵横比的适配，取较小的缩放比
export function fitScale(srcW, srcH, dstW, dstH) {
  if (srcW <= 0 || srcH <= 0 || dstW <= 0 || dstH <= 0) return -1;
  return Math.min(dstW / srcW, dstH / srcH);
}

// 脏矩形合并：两次重绘的矩形有交集就合并成一个，减少重绘次数
export function mergeDirty(a, b) {
  const x1 = Math.min(a.x, b.x), y1 = Math.min(a.y, b.y);
  const x2 = Math.max(a.x + a.w, b.x + b.w), y2 = Math.max(a.y + a.h, b.y + b.h);
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

export function intersects(a, b) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

// 裁剪：矩形超出画布就裁掉，返回可绘制区域
export function clip(rect, canvas) {
  const x = Math.max(0, rect.x), y = Math.max(0, rect.y);
  const w = Math.min(rect.x + rect.w, canvas.w) - x;
  const h = Math.min(rect.y + rect.h, canvas.h) - y;
  if (w <= 0 || h <= 0) return null;
  return { x, y, w, h };
}
