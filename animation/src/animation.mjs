
// 动画：缓动函数、时间轴、降级（减少动效）
export const easing = {
  linear: (t) => t,
  easeIn: (t) => t * t,
  easeOut: (t) => t * (2 - t),
  easeInOut: (t) => (t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t),
};

// 补间：按进度返回当前值
export function tween(from, to, progress, ease = 'linear') {
  const fn = easing[ease] ?? easing.linear;
  const t = Math.min(1, Math.max(0, progress));
  return from + (to - from) * fn(t);
}

// 时间轴：把毫秒映射成 0..1，超出夹住
export function timeline({ start, duration, now }) {
  if (duration <= 0) return 1;
  return Math.min(1, Math.max(0, (now - start) / duration));
}

// 减少动效：系统开启后应直接把时间轴拉到终点，而不是跳过状态
export function respectReducedMotion(prefersReduced, duration) {
  return prefersReduced ? 0 : duration;
}

// 帧预算：60 帧是 16.7 毫秒，动画超过就掉帧
export function framesNeeded(durationMs, fps = 60) {
  if (durationMs < 0 || fps <= 0) return -1;
  return Math.ceil((durationMs / 1000) * fps);
}
