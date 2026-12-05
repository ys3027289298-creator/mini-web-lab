
// 三个核心参数：边界粒度、退避参数、去重窗口，集中在此便于核对（结论误差不超过两成）
export const RETRY_BASE_MS = 200;      // 基础延迟
export const RETRY_CAP_MS = 8000;      // 延迟封顶
export const DEFAULT_MAX_RETRIES = 3;  // 最大重试次数
export const REPORT_WINDOW_MS = 60000; // 上报去重时间窗

// 退避：第 n 次重试延迟 = 基础延迟 * 2^n，封顶
export function backoffDelay(attempt, { baseMs = RETRY_BASE_MS, capMs = RETRY_CAP_MS } = {}) {
  return Math.min(capMs, baseMs * Math.pow(2, attempt));
}

// 指纹：djb2 哈希「组件名|错误信息」，纯函数，同样输入必得同样指纹
function hash32(input) {
  let h = 5381;
  for (let i = 0; i < input.length; i++) {
    h = ((h << 5) + h + input.charCodeAt(i)) | 0;
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function fingerprint(err, componentName = 'unknown') {
  const message = err == null ? String(err) : (err.message ?? String(err));
  const name = componentName || 'unknown';
  return { componentName: name, message, hash: hash32(`${name}|${message}`) };
}

// 错误边界：捕获范围、重试预算、降级渲染、错误上报
export function capture(err, { boundary, retryCount = 0, maxRetries = DEFAULT_MAX_RETRIES, componentName } = {}) {
  const canRetry = retryCount < maxRetries;
  return {
    handled: true,
    boundary,
    canRetry,
    // 同一次渲染里连续失败要指数退避，避免立刻又崩
    delayMs: canRetry ? backoffDelay(retryCount) : null,
    fatal: !canRetry,
    fingerprint: fingerprint(err, componentName).hash,
  };
}

// 降级：能重试的显示重试按钮，不能的显示兜底内容，且不能把技术栈暴露给用户
export function fallback(state, { message = '出了点问题' } = {}) {
  if (state.canRetry) return { render: 'retry', text: message, action: '重试' };
  return { render: 'static', text: '这个模块暂时不可用', action: null };
}

// 重试预算：有状态地记录次数，每次重试前按指数退避等待，预算用尽拒绝再次重试
export function createRetryBudget({
  maxRetries = DEFAULT_MAX_RETRIES,
  baseMs = RETRY_BASE_MS,
  capMs = RETRY_CAP_MS,
  wait = (fn, ms) => setTimeout(fn, ms),
} = {}) {
  let retryCount = 0;
  return {
    get retryCount() { return retryCount; },
    get remaining() { return Math.max(0, maxRetries - retryCount); },
    get exhausted() { return retryCount >= maxRetries; },
    nextDelay() { return retryCount >= maxRetries ? null : backoffDelay(retryCount, { baseMs, capMs }); },
    async retry(fn) {
      if (retryCount >= maxRetries) throw new Error('重试预算已用尽');
      const attempt = retryCount;
      const delayMs = backoffDelay(attempt, { baseMs, capMs });
      await new Promise((resolve) => wait(resolve, delayMs));
      retryCount++;
      try {
        return { ok: true, value: await fn(), attempt, delayMs };
      } catch (err) {
        return { ok: false, error: err, attempt, delayMs, canRetry: retryCount < maxRetries };
      }
    },
  };
}

// 上报：按「错误指纹 + 时间窗」去重，窗口内同一指纹只报一次，否则刷爆日志
export function createReporter({ now = () => Date.now(), windowMs = REPORT_WINDOW_MS } = {}) {
  const seen = new Map();
  let suppressed = 0;
  const keyOf = (input) => {
    if (typeof input === 'string') return input;
    return fingerprint(input?.error, input?.componentName).hash;
  };
  return {
    report(input, at = now()) {
      const key = keyOf(input);
      const last = seen.get(key);
      if (last !== undefined && at - last < windowMs) {
        suppressed++;
        return { sent: false, reason: 'duplicate', key };
      }
      seen.set(key, at);
      return { sent: true, key };
    },
    get size() { return seen.size; },
    get suppressed() { return suppressed; },
  };
}

// 边界粒度判定：坏了之后周围仍需显示的独立区块才单独包；控件（按钮等）不包，
// 否则样式/交互错误被吞掉，用户点不动也没有任何提示
export function shouldIsolate(section) {
  if (section.kind === 'control') return false;
  return section.independent !== false;
}

export function planBoundaries(sections = []) {
  const boundaries = [];
  const rejected = [];
  for (const section of sections) {
    if (shouldIsolate(section)) {
      boundaries.push(section.id);
    } else {
      rejected.push({
        id: section.id,
        reason: section.kind === 'control' ? 'too_fine_control' : 'not_independent',
      });
    }
  }
  return {
    boundaries,
    rejected,
    boundaryCount: boundaries.length,
    covered: sections.length ? boundaries.length / sections.length : 0,
  };
}

// 向后兼容的简版计数
export function granularity(sections) {
  const plan = planBoundaries(sections);
  return { boundaries: plan.boundaryCount, covered: plan.covered };
}

// 两种处理对照：捕获并降级（复杂但可用性高）vs 不包边界冒到全局（简单但一次小错全站白屏）。
// 先按可用性降序、再按维护成本升序，取第一项
export function rankStrategies(strategies) {
  return [...strategies].sort(
    (a, b) => (b.availability - a.availability) || (a.maintenanceCost - b.maintenanceCost),
  );
}

export function chooseStrategy(strategies) {
  return rankStrategies(strategies)[0] ?? null;
}

export const DEFAULT_STRATEGIES = [
  { id: 'boundary_degrade', availability: 0.95, maintenanceCost: 0.6 },
  { id: 'global_only', availability: 0.6, maintenanceCost: 0.1 },
];

// 会话：按事件流驱动边界状态，时间戳全部由事件携带，内部不读时钟，保证可重放
export function createSession({ maxRetries = DEFAULT_MAX_RETRIES, windowMs = REPORT_WINDOW_MS } = {}) {
  const reporter = createReporter({ now: () => 0, windowMs });
  const retryCounts = new Map();
  const states = new Map();
  const events = [];

  return {
    handle(event) {
      events.push(event);
      const boundary = event.boundary ?? 'page';

      if (event.type === 'error') {
        const fp = fingerprint(event.error, event.componentName);
        const report = reporter.report(
          { error: event.error, componentName: event.componentName },
          event.at ?? 0,
        );
        const retryCount = retryCounts.get(boundary) ?? 0;
        const state = capture(event.error, {
          boundary, retryCount, maxRetries, componentName: event.componentName,
        });
        const snapshot = {
          boundary,
          status: state.fatal ? 'fatal' : 'degraded',
          canRetry: state.canRetry,
          retryCount,
          delayMs: state.delayMs,
          fallback: fallback(state),
          fingerprint: fp.hash,
          reported: report.sent,
        };
        states.set(boundary, snapshot);
        return snapshot;
      }

      if (event.type === 'retry') {
        const prev = retryCounts.get(boundary) ?? 0;
        const delayMs = backoffDelay(prev); // 本次重试前实际等待的退避
        const retryCount = prev + 1;
        retryCounts.set(boundary, retryCount);
        const canRetry = retryCount < maxRetries;
        const snapshot = {
          boundary,
          status: canRetry ? 'degraded' : 'fatal',
          canRetry,
          retryCount,
          delayMs: canRetry ? backoffDelay(retryCount) : null,
          waitedMs: delayMs,
          fallback: fallback({ canRetry }),
          fingerprint: states.get(boundary)?.fingerprint ?? null,
          reported: false,
        };
        states.set(boundary, snapshot);
        return snapshot;
      }

      throw new Error(`未知事件类型: ${event.type}`);
    },
    get state() { return Object.fromEntries(states); },
    get events() { return events; },
  };
}

// 重放：同一串错误事件放两遍，降级结果必须逐次相同
export function replaySession(events, options) {
  const session = createSession(options);
  const outputs = events.map((event) => session.handle(event));
  return { outputs, state: session.state };
}
