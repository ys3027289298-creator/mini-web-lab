
// 可见性探测：阈值、去重上报、可见时长、不可见时暂停
export function ratio(rect, viewport) {
  const w = Math.max(0, Math.min(rect.x + rect.width, viewport.width) - Math.max(rect.x, viewport.x ?? 0));
  const h = Math.max(0, Math.min(rect.y + rect.height, viewport.height) - Math.max(rect.y, viewport.y ?? 0));
  const area = rect.width * rect.height;
  if (area <= 0) return 0;
  return (w * h) / area;
}

// 触发：第一次达到阈值时上报一次，之后再进不再重复上报
export function createObserver({ threshold = 0.5 } = {}) {
  const fired = new Set();
  return {
    update(id, r) {
      if (fired.has(id)) return { report: false, reason: 'already' };
      if (r < threshold) return { report: false, reason: 'below' };
      fired.add(id);
      return { report: true };
    },
    reset(id) { fired.delete(id); },
    get count() { return fired.size; },
  };
}

// 时长：可见时间长到一定值才算「真的看过」，划过不算
export function dwell(visibleMs, { thresholdMs = 1000 } = {}) {
  return { counted: visibleMs >= thresholdMs, ms: visibleMs };
}

// 暂停：不可见时要停掉动画和轮询，否则后台一直在耗电
export function shouldPause(visibleRatio, { pauseBelow = 0 } = {}) {
  return visibleRatio <= pauseBelow;
}
