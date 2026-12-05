
// 滚动行为：锚点保持、方向判定、到底判定、节流
export function direction(prev, next, { threshold = 0 } = {}) {
  const d = next - prev;
  if (Math.abs(d) <= threshold) return 'none';
  return d > 0 ? 'down' : 'up';
}

// 到底：留一点余量，因为不同浏览器的取整不同
export function atBottom({ scrollTop, clientHeight, scrollHeight }, { margin = 2 } = {}) {
  return scrollTop + clientHeight >= scrollHeight - margin;
}

// 恢复位置：内容高度还不足时不能立刻恢复，要等渲染完
export function canRestore(desired, currentMax) {
  return desired <= currentMax;
}

// 节流：滚动事件频率很高，按帧合并
export function createThrottle(fn, { waitMs = 16, now = () => Date.now() } = {}) {
  let last = -Infinity;
  let pending = null;
  return {
    call(...args) {
      const t = now();
      if (t - last >= waitMs) { last = t; fn(...args); return 'called'; }
      pending = args;
      return 'queued';
    },
    flush() {
      if (pending) { const a = pending; pending = null; last = now(); fn(...a); return true; }
      return false;
    },
  };
}
