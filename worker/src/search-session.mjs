// 防抖窗口标定 + 搜索会话状态机（序号权威 / 过期丢弃 / 取消上一代）。
// 定时器与时钟全部可注入：生产用真实定时器，测试/回放用虚拟时钟做确定性驱动。

// 防抖窗口 = 平均击键间隔 × 系数，再夹在 [MIN, MAX]。
// 系数 1.5：窗口约为一个典型击键间隔的 1.5 倍，连续输入（间隔都小于窗口）
// 不会在词中间触发查询；最后一键之后等满窗口才计算，避免每个键都跑 5 万条匹配。
export const DEBOUNCE_FACTOR = 1.5;
export const DEBOUNCE_MIN_MS = 120; // 再快的打字节奏也至少等 120ms，否则防抖形同虚设
export const DEBOUNCE_MAX_MS = 300; // 超过 300ms 用户会明显觉得「结果慢半拍」

export function meanGap(gaps) {
  if (!gaps.length) return 0;
  let sum = 0;
  for (const g of gaps) sum += g;
  return sum / gaps.length;
}

/**
 * 由用户的平均输入间隔导出防抖窗口（毫秒，四舍五入到整数）。
 * 公式即题面口径：窗口跟着平均击键间隔走，而不是拍一个固定 200ms。
 */
export function debounceWindowFromTyping(gaps, {
  factor = DEBOUNCE_FACTOR,
  min = DEBOUNCE_MIN_MS,
  max = DEBOUNCE_MAX_MS,
} = {}) {
  const avg = meanGap(gaps);
  if (avg <= 0) return min;
  return Math.min(max, Math.max(min, Math.round(avg * factor)));
}

/**
 * 虚拟时钟：手动 advance 触发到期定时器，并冲刷其间产生的微任务。
 * 用于确定性回放——不依赖真实 setTimeout 的调度抖动。
 */
export function createVirtualTimers(start = 0) {
  let now = start;
  let nextId = 1;
  const timers = new Map(); // id -> { at, fn }
  return {
    now: () => now,
    setTimeout(fn, ms = 0) {
      const id = nextId++;
      timers.set(id, { at: now + Math.max(0, ms), fn });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    hasPending() {
      return timers.size > 0;
    },
    pendingCount() {
      return timers.size;
    },
    // 把时钟推进 deltaMs，依次触发所有到期回调；回调里新挂的、也到期的定时器继续触发。
    async advance(deltaMs) {
      const target = now + deltaMs;
      // 循环处理：每次取最早到期且 <= target 的定时器
      for (let guard = 0; guard < 10000; guard++) {
        let dueId = null;
        let dueAt = Infinity;
        for (const [id, t] of timers) {
          if (t.at <= target && t.at < dueAt) {
            dueAt = t.at;
            dueId = id;
          }
        }
        if (dueId === null) break;
        const t = timers.get(dueId);
        timers.delete(dueId);
        now = dueAt;
        t.fn();
        // 让 await 链（execute/render 的 Promise 续体）跑完
        await Promise.resolve();
        await Promise.resolve();
      }
      now = target;
      // 冲刷可能遗留的微任务
      await Promise.resolve();
    },
    // 推进到下一个定时器到期点并触发（回放按键序列时用固定步长也行，这个更省事）
    async flushDue() {
      if (!timers.size) return;
      let dueAt = Infinity;
      for (const t of timers.values()) dueAt = Math.min(dueAt, t.at);
      await this.advance(Math.max(0, dueAt - now));
    },
  };
}

/**
 * 搜索会话：把「输入事件 → 防抖 → 带序号的执行 → 只渲染最新一代」做成确定性状态机。
 *
 * options:
 *   waitMs        防抖窗口
 *   now/setTimeout/clearTimeout  时钟与定时器注入
 *   execute({seq,q}) => Promise<results>   实际计算（Worker 客户端或内存执行器）
 *   render({seq,q,results})                主线程渲染 sink（只对最新 seq 调用）
 *   onCancelGeneration?(prevSeq, nextSeq)  新一代触发时取消上一代在途计算
 *   onDrop?(info)                          过期结果被丢弃时回调（计数/观测）
 *   onError?(err,{seq,q})
 */
export function createSearchSession(options = {}) {
  const {
    waitMs = DEBOUNCE_MIN_MS,
    now = () => Date.now(),
    setTimeout: setTimer = (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: clearTimer = (id) => globalThis.clearTimeout(id),
    execute,
    render,
    onCancelGeneration,
    onDrop,
    onError,
  } = options;

  let timerId = null;
  let query = '';
  let currentSeq = 0; // 已派发的最大请求序号（也是唯一允许渲染的序号）
  let lastKeyAt = null;
  const gaps = [];
  const keyLog = [];
  const runLog = [];
  const renderLog = [];
  const drops = [];
  const cancels = [];

  function disarm() {
    if (timerId !== null) {
      clearTimer(timerId);
      timerId = null;
    }
  }

  async function fire() {
    timerId = null;
    const q = query;
    const seq = ++currentSeq;
    runLog.push({ seq, q, at: now() });
    if (seq > 1) {
      cancels.push({ prevSeq: seq - 1, seq, at: now() });
      onCancelGeneration?.(seq - 1, seq);
    }
    let results;
    try {
      results = await execute({ seq, q });
    } catch (err) {
      if (seq === currentSeq) onError?.(err, { seq, q });
      return;
    }
    // 序号权威：等待期间用户又敲了键并触发了更新一代，则本代结果一律丢弃。
    if (seq !== currentSeq) {
      const info = { seq, currentSeq, q };
      drops.push(info);
      onDrop?.(info);
      return;
    }
    renderLog.push({ seq, q, count: Array.isArray(results) ? results.length : 0, at: now() });
    render?.({ seq, q, results });
  }

  /** 一次按键：更新查询、记录击键间隔、重置防抖窗。返回本次调度信息。 */
  function input(q, at = now()) {
    query = String(q ?? '');
    if (lastKeyAt !== null) gaps.push(at - lastKeyAt);
    lastKeyAt = at;
    keyLog.push({ q: query, at });
    disarm();
    timerId = setTimer(() => {
      void fire();
    }, waitMs);
    return { scheduled: true, waitMs, gaps: gaps.slice() };
  }

  /** 立即触发一次计算（测试/回放用，跳过防抖等待）。 */
  function flush() {
    disarm();
    return fire();
  }

  function destroy() {
    disarm();
  }

  return {
    input,
    flush,
    destroy,
    get seq() {
      return currentSeq;
    },
    get query() {
      return query;
    },
    get gaps() {
      return gaps.slice();
    },
    get keyLog() {
      return keyLog.slice();
    },
    get runLog() {
      return runLog.slice();
    },
    get renderLog() {
      return renderLog.slice();
    },
    get drops() {
      return drops.slice();
    },
    get cancels() {
      return cancels.slice();
    },
  };
}
