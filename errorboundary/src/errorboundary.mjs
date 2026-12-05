
// 错误边界：捕获范围、重试预算、降级渲染、错误上报
export function capture(err, { boundary, retryCount = 0, maxRetries = 3 } = {}) {
  const canRetry = retryCount < maxRetries;
  return {
    handled: true,
    boundary,
    canRetry,
    // 同一次渲染里连续失败要指数退避，避免立刻又崩
    delayMs: canRetry ? Math.min(8000, 200 * Math.pow(2, retryCount)) : null,
    fatal: !canRetry,
  };
}

// 降级：能重试的显示重试按钮，不能的显示兜底内容，且不能把技术栈暴露给用户
export function fallback(state, { message = '出了点问题' } = {}) {
  if (state.canRetry) return { render: 'retry', text: message, action: '重试' };
  return { render: 'static', text: '这个模块暂时不可用', action: null };
}

// 上报：同一个错误在同一会话里只报一次，否则刷爆日志
export function createReporter({ now = () => Date.now(), windowMs = 60000 } = {}) {
  const seen = new Map();
  return {
    report(key, at = now()) {
      const last = seen.get(key);
      if (last !== undefined && at - last < windowMs) return { sent: false, reason: 'duplicate' };
      seen.set(key, at);
      return { sent: true };
    },
    get size() { return seen.size; },
  };
}

// 边界粒度：包得太粗一个错全白屏，太细代码冗余，按「能独立降级的区块」定
export function granularity(sections) {
  const independent = sections.filter((s) => s.independent !== false);
  return { boundaries: independent.length, covered: independent.length / Math.max(1, sections.length) };
}
