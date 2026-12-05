
// 骨架屏：形状匹配、最短展示时间、内容就绪后切换
export function shouldShow({ loading, waitedMs, minMs = 300, contentReady }) {
  if (!loading && contentReady) return waitedMs < minMs ? { show: true, reason: 'min_time' } : { show: false };
  if (!loading) return { show: false };
  // 太快就出骨架会闪一下，等过了阈值再显示
  return waitedMs >= minMs ? { show: true, reason: 'slow' } : { show: false, reason: 'too_fast' };
}

// 形状：骨架的块数应与真实内容的块数接近，差太多会在加载完成时跳一下
export function shape(real) {
  if (!real || !real.items) return { rows: 3, ratio: 1 };
  return { rows: Math.min(10, real.items), ratio: real.items > 10 ? 10 / real.items : 1 };
}

// 高度：骨架块的高度要按真实行高算，不能拍一个固定值
export function blockHeight(lineHeight, lines = 3, gap = 8) {
  return lines * lineHeight + (lines - 1) * gap;
}

// 闪烁阈值：低于这个时长不显示骨架，直接空白，避免闪
export function flickerGuard(waitedMs, { threshold = 200 } = {}) {
  return waitedMs >= threshold;
}
