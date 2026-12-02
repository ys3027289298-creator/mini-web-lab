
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

// 高清屏：设备像素比从宿主读，不写死；缺失或非法退回 1
export function resolveDpr(raw) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

export function readDpr(win = globalThis) {
  return resolveDpr(win?.devicePixelRatio);
}

// 画布像素宽 = 显示宽 * dpr；像素尺寸和样式尺寸是两回事
export function backingSize(cssW, cssH, dpr = 1) {
  const d = resolveDpr(dpr);
  return { width: Math.round(cssW * d), height: Math.round(cssH * d), dpr: d };
}

// 只加像素不加样式，显示尺寸仍是 CSS 尺寸；上下文按 dpr 缩放，坐标逻辑不变
export function applyHiDPI(canvas, ctx, cssW, cssH, dpr = 1) {
  const { width, height, dpr: d } = backingSize(cssW, cssH, dpr);
  canvas.width = width;
  canvas.height = height;
  if (canvas.style) {
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
  }
  // 设 width/height 会重置上下文状态，所以缩放必须放在后面
  if (ctx?.setTransform) ctx.setTransform(d, 0, 0, d, 0, 0);
  return { width, height, dpr: d };
}

// 浏览器画布面积上限：4096 * 4096，超过直接返回空白且不报错
export const MAX_CANVAS_AREA = 16_777_216;
// 打印与下载取 2~3 倍，超过收益小于内存与耗时
export const MAX_EXPORT_SCALE = 3;

export function maxAreaScale(cssW, cssH, maxArea = MAX_CANVAS_AREA) {
  if (!(cssW > 0) || !(cssH > 0) || !(maxArea > 0)) return 0;
  return Math.sqrt(maxArea / (cssW * cssH));
}

// 离屏导出规划：倍数先夹到上限，再被面积上限夹一次；向下取整保证不越界
export function planExport(cssW, cssH, { scale = 2, maxScale = MAX_EXPORT_SCALE, maxArea = MAX_CANVAS_AREA } = {}) {
  if (!(cssW > 0) || !(cssH > 0) || !(scale > 0)) return null;
  const cap = Math.min(maxScale, maxAreaScale(cssW, cssH, maxArea));
  const used = Math.min(scale, cap);
  const width = Math.floor(cssW * used);
  const height = Math.floor(cssH * used);
  return { width, height, scale: used, requestedScale: scale, clamped: used < scale };
}

// 重绘到一个新的离屏画布，按目标倍数一次画完；draw 收 CSS 尺寸坐标
export function renderExport({ createCanvas, draw, cssW, cssH, scale = 2, maxScale, maxArea }) {
  const plan = planExport(cssW, cssH, { scale, maxScale, maxArea });
  if (!plan) return null;
  const canvas = createCanvas(plan.width, plan.height);
  const ctx = canvas.getContext('2d');
  if (ctx?.setTransform) ctx.setTransform(plan.scale, 0, 0, plan.scale, 0, 0);
  draw(ctx, plan);
  return { canvas, plan };
}

// 字体就绪：有 FontFaceSet 就等 ready，没有就直接画（不能无限等）
export function fontsReady(doc = globalThis.document) {
  const set = doc?.fonts;
  if (!set?.ready) return Promise.resolve(true);
  return Promise.resolve(set.ready).then(() => true, () => false);
}

// 字体转路径的替代方案不做，统一等 ready；等待失败仍继续画，避免导出卡死
export async function withFonts(doc, draw) {
  const ok = await fontsReady(doc);
  return draw(ok);
}

// 导出方式对照：耗时短的优先，其次清晰度高的，同名稳定排序
export function rankExportMethods(methods) {
  return [...methods]
    .sort((a, b) => a.timeMs - b.timeMs || b.clarity - a.clarity || String(a.name).localeCompare(String(b.name)))
    .map((m) => m.name);
}

export function pickExportMethod(methods) {
  const rank = rankExportMethods(methods);
  return rank[0] ?? null;
}
