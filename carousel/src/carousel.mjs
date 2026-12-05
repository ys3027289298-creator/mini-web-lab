
// 轮播：索引夹住、循环、自动播放暂停、滑动阈值
export function step(current, total, delta, { loop = true } = {}) {
  if (total <= 0) return 0;
  let n = current + delta;
  if (loop) return ((n % total) + total) % total;
  return Math.max(0, Math.min(total - 1, n));
}

// 滑动：位移超过阈值才算切换，否则回弹
export function swipe(dx, { threshold = 50, total = 3, current = 0 } = {}) {
  if (Math.abs(dx) < threshold) return { index: current, changed: false, reason: 'below_threshold' };
  return { index: step(current, total, dx < 0 ? 1 : -1), changed: true };
}

// 自动播放：用户操作之后要暂停一段时间，否则刚切过去就被自动翻走
export function autoplayState(action, { pauseMs = 5000, now = () => Date.now(), lastActionAt = 0 } = {}) {
  if (action === 'user') return { paused: true, until: now() + pauseMs };
  if (action === 'tick') return { paused: now() < lastActionAt + pauseMs };
  return { paused: false };
}

// 预加载：只加载当前和相邻的，全部加载会拖慢首屏
export function preload(target, total, { radius = 1 } = {}) {
  const out = [];
  for (let d = -radius; d <= radius; d++) {
    const i = ((target + d) % total + total) % total;
    if (!out.includes(i)) out.push(i);
  }
  return out;
}
