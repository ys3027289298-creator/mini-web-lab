
// 请求封装：超时、取消、重试、并发限制、去重
//
// 本文件在原 createClient（FIFO + in-flight 去重，行为保持不变）之外，
// 新增一套面向「首屏 20 请求 / 浏览器并发 6」场景的确定性调度内核：
//   - PriorityHeap：(有效优先级, 入队序号) 全序比较，同优先级按提交顺序，
//     不依赖对象遍历顺序 / Math.random，同一序列两次回放顺序一致；
//   - createRequestQueue：单队列优先级堆 或 按域名分队列，
//     低优先级等待超过 promoteAfterMs 即老化提权（aging）；
//   - 时间窗去重：窗口由接口缓存策略（Cache-Control max-age / no-store）
//     导出，且只对幂等方法（GET/HEAD/PUT/DELETE/OPTIONS/TRACE）生效，
//     POST 等写请求永远不去重（两个相同 URL 的 POST 是两个独立动作）。

export function createClient({ fetchImpl, timeoutMs = 1000, retries = 0, concurrency = 2 } = {}) {
  const inflight = new Map();
  const queue = [];
  let running = 0;
  const runNext = () => {
    if (running >= concurrency || !queue.length) return;
    running++;
    const job = queue.shift();
    job.fn().then(job.resolve, job.reject).finally(() => { running--; runNext(); });
  };
  const schedule = (fn) => new Promise((resolve, reject) => { queue.push({ fn, resolve, reject }); runNext(); });
  return {
    async request(key, fn) {
      if (inflight.has(key)) return inflight.get(key);
      const task = schedule(async () => {
        let last;
        for (let i = 0; i <= retries; i++) {
          const ac = new AbortController();
          const timer = setTimeout(() => ac.abort(new Error('timeout')), timeoutMs);
          try {
            const r = await fn({ signal: ac.signal });
            clearTimeout(timer);
            return r;
          } catch (err) {
            clearTimeout(timer); last = err;
            if (err.name === 'AbortError' || i === retries) throw err;
          }
        }
        throw last;
      }).finally(() => inflight.delete(key));
      inflight.set(key, task);
      return task;
    },
    get inflightCount() { return inflight.size; },
    get queueLength() { return queue.length; },
    get running() { return running; },
  };
}

// ---------------------------------------------------------------------------
// 优先级与并发常量
// ---------------------------------------------------------------------------

export const PRIORITY = Object.freeze({
  CRITICAL: 0, // 首屏关键：CSS/JS、首屏数据、LCP 图
  NORMAL: 1,   // 首屏可见但非关键：画廊、推荐、库存、优惠券
  BACKGROUND: 2, // 后台：头像、埋点、日志、下单
});

/** 浏览器对同一源（origin）的 HTTP/1.1 并发连接上限；题面场景取 6。 */
export const CONCURRENCY_LIMIT = 6;

/**
 * 堆内调度秩（数值越小越先出堆）。业务侧声明的 PRIORITY（0/1/2）入堆时
 * 映射成带间隔的秩；老化提权把任务放进 CRITICAL 与 NORMAL 之间的 AGED 带：
 *   - 原生首屏关键（0）拥有绝对优先权，任何提权任务都不能越过它；
 *   - 超时低优先级进入 AGED（10），越过所有未提权的普通（20）/后台（30），
 *     饿死被阈值机制终结；
 *   - 同秩内按入队时刻 tieTime、再按提交序号 seq 全序 tiebreak。
 */
export const SCHED_RANK = Object.freeze({
  CRITICAL: 0,
  AGED: 10,
  NORMAL: 20,
  BACKGROUND: 30,
});

export function schedRankForPriority(priority) {
  if (priority === PRIORITY.CRITICAL) return SCHED_RANK.CRITICAL;
  if (priority === PRIORITY.NORMAL) return SCHED_RANK.NORMAL;
  return SCHED_RANK.BACKGROUND;
}

/**
 * 场景校准出的去重窗口（毫秒）：
 * 被重复请求的 /v1/cart/summary 声明 `Cache-Control: public, max-age=60`，
 * 窗口与服务端新鲜期对齐 = 60_000ms（推导见 dedupWindowMsFromPolicy）。
 * ±20% 容差带：[48_000, 72_000]。
 */
export const DEDUP_WINDOW_MS = 60_000;

/**
 * 提权阈值公式（题面指定口径）：
 *   promoteThreshold = 高优先级请求平均到达间隔 × 队列深度
 * 含义：高优先级流以平均 Āt 间隔持续到达、队列里压着 Q 个请求时，
 * 一个低优先级请求最坏要等约 Q·Āt 才轮到；超过这个估计值就提权，
 * 避免低优先级被持续到来的高优先级饿死。
 */
export function promoteThresholdFromStats({ meanHighArrivalGapMs, queueDepth }) {
  const gap = Number(meanHighArrivalGapMs);
  const depth = Number(queueDepth);
  if (!Number.isFinite(gap) || gap < 0) throw new RangeError('meanHighArrivalGapMs must be a finite non-negative number');
  if (!Number.isInteger(depth) || depth < 0) throw new RangeError('queueDepth must be a non-negative integer');
  return gap * depth;
}

/** 到达间隔的算术平均：(末到达 - 首到达) / (n - 1)；n<2 时为 0。 */
export function meanArrivalGap(arrivalTimes) {
  const t = [...arrivalTimes].map(Number).sort((a, b) => a - b);
  if (t.length < 2) return 0;
  return (t[t.length - 1] - t[0]) / (t.length - 1);
}

// ---------------------------------------------------------------------------
// HTTP 方法幂等性与去重键
// ---------------------------------------------------------------------------

// RFC 9110 定义的幂等方法；窗口/合并去重只对它们生效。
export const IDEMPOTENT_METHODS = Object.freeze(new Set(['GET', 'HEAD', 'PUT', 'DELETE', 'OPTIONS', 'TRACE']));

export function isIdempotentMethod(method) {
  return IDEMPOTENT_METHODS.has(String(method || 'GET').toUpperCase());
}

/** 归一化 URL：去掉 fragment，保留 origin/path/query（query 是接口身份的一部分）。 */
export function normalizeUrl(url) {
  try {
    const u = new URL(url);
    u.hash = '';
    return u.origin + u.pathname + u.search;
  } catch {
    return String(url);
  }
}

/** 去重身份 = 方法 + 归一化 URL。 */
export function dedupKeyOf({ method = 'GET', url } = {}) {
  return `${String(method || 'GET').toUpperCase()} ${normalizeUrl(url)}`;
}

export function domainOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return 'default';
  }
}

/**
 * 解析 Cache-Control 中与新鲜度相关的指令。
 * 返回 { noStore, noCache, maxAgeMs }；无 max-age 时 maxAgeMs=null。
 */
export function parseCacheControl(header) {
  const out = { noStore: false, noCache: false, maxAgeMs: null };
  if (!header) return out;
  for (const raw of String(header).split(',')) {
    const d = raw.trim().toLowerCase();
    if (d === 'no-store') out.noStore = true;
    else if (d === 'no-cache') out.noCache = true;
    else if (d.startsWith('max-age=')) {
      const v = Number(d.slice('max-age='.length).trim());
      if (Number.isFinite(v) && v >= 0) out.maxAgeMs = v * 1000;
    }
  }
  return out;
}

/**
 * 由接口缓存策略定出去重窗口：
 *   - no-store / no-cache → 0（不做无校验窗口去重，仅保留 in-flight 合并）；
 *   - 有 max-age=N → N·1000，与服务端新鲜期严格对齐：窗口内的结果在 HTTP
 *     缓存语义下本来就新鲜，不会拿到比浏览器缓存更旧的数据；
 *   - 无策略 → null，由调用方使用客户端默认窗口。
 * 显式 maxAgeMs 等同于 max-age 指令（场景表 / 测试用）。
 */
export function dedupWindowMsFromPolicy(policy = {}) {
  const { cacheControl, maxAgeMs } = policy;
  const cc = parseCacheControl(cacheControl);
  if (cc.noStore || cc.noCache) return 0;
  if (Number.isFinite(maxAgeMs) && maxAgeMs >= 0) return maxAgeMs;
  if (cc.maxAgeMs !== null) return cc.maxAgeMs;
  return null;
}

// ---------------------------------------------------------------------------
// 确定性二叉堆：按 (priority 升序, seq 升序) 取最小；支持改优先级
// ---------------------------------------------------------------------------

class HeapEntry {
  constructor(item, priority, seq, tieTime = 0) {
    this.item = item;
    this.priority = priority;
    this.seq = seq;
    this.tieTime = tieTime; // 同优先级时的 age 键（入队时刻），让最老的等待者先出
    this.index = -1;
  }
}

function entryLess(a, b) {
  if (a.priority !== b.priority) return a.priority < b.priority;
  if (a.tieTime !== b.tieTime) return a.tieTime < b.tieTime;
  return a.seq < b.seq;
}

export class PriorityHeap {
  constructor() {
    this._a = [];
  }

  get size() { return this._a.length; }

  push(item, priority, seq = 0, tieTime = 0) {
    const e = new HeapEntry(item, priority, seq, tieTime);
    e.index = this._a.length;
    this._a.push(e);
    this._siftUp(e.index);
    return e;
  }

  /** 弹出全序最小项的 item；堆空返回 undefined。 */
  pop() {
    const a = this._a;
    if (a.length === 0) return undefined;
    const top = a[0];
    const last = a.pop();
    if (a.length > 0) {
      a[0] = last;
      last.index = 0;
      this._siftDown(0);
    }
    top.index = -1;
    return top.item;
  }

  peek() {
    return this._a.length ? this._a[0].item : undefined;
  }

  /** Aging 提权：把已在堆中的项改到更高优先级（数值更小）并恢复堆序。 */
  reprioritize(entry, newPriority) {
    if (!entry || entry.index < 0 || this._a[entry.index] !== entry) return;
    const old = entry.priority;
    entry.priority = newPriority;
    if (newPriority < old) this._siftUp(entry.index);
    else if (newPriority > old) this._siftDown(entry.index);
  }

  /** 按当前比较器导出全部项（测试/排障，顺序不保证）。 */
  entries() {
    return this._a.map((e) => ({ item: e.item, priority: e.priority, seq: e.seq }));
  }

  _siftUp(i) {
    const a = this._a;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!entryLess(a[i], a[p])) break;
      this._swap(i, p);
      i = p;
    }
  }

  _siftDown(i) {
    const a = this._a;
    const n = a.length;
    for (;;) {
      const l = (i * 2) + 1;
      const r = l + 1;
      let best = i;
      if (l < n && entryLess(a[l], a[best])) best = l;
      if (r < n && entryLess(a[r], a[best])) best = r;
      if (best === i) break;
      this._swap(i, best);
      i = best;
    }
  }

  _swap(i, j) {
    const a = this._a;
    const tmp = a[i];
    a[i] = a[j];
    a[j] = tmp;
    a[i].index = i;
    a[j].index = j;
  }
}

// ---------------------------------------------------------------------------
// 生产级调度队列：并发上限 + 优先级堆 + 老化提权 + 幂等时间窗去重
// ---------------------------------------------------------------------------

/**
 * @param {object} options
 * @param {number} options.concurrency      单队列并发上限（默认 6）
 * @param {'single-heap'|'per-domain'} options.strategy
 *        single-heap：全局一个优先级堆，共享 concurrency 个 worker；
 *        per-domain：每个域名一个优先级堆 + 独立 worker 池
 *        （默认每域 domainConcurrency=6，对齐浏览器每源 6 连接）。
 * @param {number} options.domainConcurrency per-domain 时每域并发（默认 6）
 * @param {number} options.promoteAfterMs    低优先级最长等待，超时提权
 * @param {number} options.dedupWindowMs     默认去重窗口（默认 DEDUP_WINDOW_MS）
 * @param {() => number} options.clock       可注入时钟（测试确定性）
 * @param {(e: object) => void} options.onEvent 事件回调
 */
export function createRequestQueue(options = {}) {
  const {
    concurrency = CONCURRENCY_LIMIT,
    strategy = 'single-heap',
    domainConcurrency = CONCURRENCY_LIMIT,
    promoteAfterMs = Number.POSITIVE_INFINITY,
    dedupWindowMs = DEDUP_WINDOW_MS,
    clock = () => Date.now(),
    onEvent = null,
  } = options;

  if (!['single-heap', 'per-domain'].includes(strategy)) {
    throw new RangeError(`unknown strategy: ${strategy}`);
  }

  const globalHeap = new PriorityHeap();
  /** @type {Map<string, PriorityHeap>} */
  const domainHeaps = new Map();
  /** @type {Map<string, {running: number, limit: number}>} */
  const pools = new Map();
  const waitingJobs = new Set();
  /** @type {Map<string, {status:'inflight'|'settled', promise?: Promise<unknown>, settledAt?: number, result?: unknown}>} */
  const dedup = new Map();

  let seq = 0;
  let runningTotal = 0;
  let peakWaiting = 0;
  const highArrivalTimes = [];
  const stats = {
    submitted: 0,
    executed: 0,
    dedupInflight: 0,
    dedupWindow: 0,
    nonIdempotentBypassed: 0,
    promotions: 0,
  };
  const orderLog = [];

  const emit = (e) => {
    orderLog.push(e);
    if (onEvent) onEvent(e);
  };

  const heapFor = (queueId) => {
    if (strategy === 'single-heap') return globalHeap;
    let h = domainHeaps.get(queueId);
    if (!h) {
      h = new PriorityHeap();
      domainHeaps.set(queueId, h);
      pools.set(queueId, { running: 0, limit: domainConcurrency });
    }
    return h;
  };

  /**
   * 提交一个请求。
   * @param {string|{method?:string,url?:string,key?:string}} spec
   *        字符串视为自定义去重 key（按 GET 幂等语义处理）；对象用 method+url。
   * @param {(ctx: {signal?: AbortSignal}) => Promise<unknown>|unknown} fn 执行体
   * @param {object} [opts] { priority, method, url, cacheControl, maxAgeMs,
   *                          dedupWindowMs, dedup, domain }
   * @returns {Promise<unknown>}
   */
  function request(spec, fn, opts = {}) {
    const isStringSpec = typeof spec === 'string';
    // 路由参数既可放在第三参 opts，也可直接写在 spec 对象里（两种调用风格都支持）
    const pick = (k) => (opts[k] !== undefined ? opts[k] : (!isStringSpec ? spec[k] : undefined));
    const method = String(pick('method') || 'GET').toUpperCase();
    const url = pick('url');
    const customKey = isStringSpec ? spec : spec.key;
    const key = opts.dedupKey
      || (customKey !== undefined ? String(customKey) : dedupKeyOf({ method, url }));
    const queueId = pick('domain') || (url ? domainOf(url) : 'default');
    const priority = pick('priority') ?? PRIORITY.NORMAL;
    const cacheControl = pick('cacheControl');
    const maxAgeMs = pick('maxAgeMs');
    const dedupWindowMsOpt = pick('dedupWindowMs');
    const dedupEnabled = pick('dedup');
    const now = clock();

    stats.submitted += 1;
    if (priority === PRIORITY.CRITICAL) highArrivalTimes.push(now);

    // ---- 去重门：仅幂等方法；POST 等写请求直接放行，两个相同 POST 各自执行 ----
    const idempotent = isIdempotentMethod(method);
    if (!idempotent) stats.nonIdempotentBypassed += 1;

    if (idempotent && dedupEnabled !== false) {
      const policyWindow = dedupWindowMsFromPolicy({ cacheControl, maxAgeMs });
      const windowMs = dedupWindowMsOpt ?? (policyWindow !== null ? policyWindow : dedupWindowMs);
      const existing = dedup.get(key);
      if (existing) {
        if (existing.status === 'inflight' && existing.promise) {
          stats.dedupInflight += 1;
          emit({ type: 'dedup', hit: 'inflight', key, at: now, method, url });
          return existing.promise;
        }
        if (existing.status === 'settled' && windowMs > 0 && now - existing.settledAt <= windowMs) {
          stats.dedupWindow += 1;
          emit({ type: 'dedup', hit: 'window', key, at: now, ageMs: now - existing.settledAt, method, url });
          return Promise.resolve(existing.result);
        }
        // 窗口过期 / 策略不允许窗口缓存：旧条目作废，重新执行
        dedup.delete(key);
      }
    }

    // ---- 建任务并入堆 ----
    const mySeq = ++seq;
    const job = {
      seq: mySeq,
      key,
      method,
      url,
      domain: queueId,
      priority,                  // 原始业务优先级（老化判据）
      effPriority: schedRankForPriority(priority), // 堆内调度秩（提权后进入 AGED 带）
      enqueuedAt: now,
      promotedAt: null,
      state: 'waiting',
      heapEntry: null,
      fn,
      resolve: null,
      reject: null,
    };

    const task = new Promise((resolve, reject) => {
      job.resolve = resolve;
      job.reject = reject;
    });

    if (idempotent && dedupEnabled !== false) {
      dedup.set(key, { status: 'inflight', promise: task });
    }

    job.heapEntry = heapFor(queueId).push(job, job.effPriority, job.seq, job.enqueuedAt);
    waitingJobs.add(job);
    peakWaiting = Math.max(peakWaiting, waitingJobs.size);
    emit({ type: 'enqueue', seq: job.seq, key, method, url, domain: queueId, priority, at: now });

    pump();
    return task;
  }

  /** 老化扫描：等待超过 promoteAfterMs 的非关键任务提权到 CRITICAL。 */
  function ageSweep(now) {
    for (const job of waitingJobs) {
      if (job.priority === PRIORITY.CRITICAL || job.promotedAt !== null) continue;
      if (now - job.enqueuedAt >= promoteAfterMs) {
        job.promotedAt = now;
        job.effPriority = SCHED_RANK.AGED;
        stats.promotions += 1;
        const h = strategy === 'single-heap' ? globalHeap : domainHeaps.get(job.domain);
        if (h && job.heapEntry) h.reprioritize(job.heapEntry, SCHED_RANK.AGED);
        emit({
          type: 'promote', seq: job.seq, key: job.key, domain: job.domain,
          waitedMs: now - job.enqueuedAt, at: now,
        });
      }
    }
  }

  function pump() {
    ageSweep(clock());

    if (strategy === 'single-heap') {
      while (runningTotal < concurrency && globalHeap.size > 0) {
        const job = globalHeap.pop();
        if (!job || job.state !== 'waiting') continue;
        dispatch(job);
      }
      return;
    }

    // per-domain：域名按字典序遍历，多队列之间的派发次序也确定
    for (const queueId of [...domainHeaps.keys()].sort()) {
      const h = domainHeaps.get(queueId);
      const pool = pools.get(queueId);
      while (pool.running < pool.limit && h.size > 0) {
        const job = h.pop();
        if (!job || job.state !== 'waiting') continue;
        dispatch(job);
      }
    }
  }

  function dispatch(job) {
    job.state = 'running';
    waitingJobs.delete(job);
    if (strategy === 'single-heap') runningTotal += 1;
    else pools.get(job.domain).running += 1;
    stats.executed += 1;
    const startedAt = clock();
    emit({
      type: 'dispatch', seq: job.seq, key: job.key, method: job.method, url: job.url,
      domain: job.domain, priority: job.priority, effPriority: job.effPriority,
      promoted: job.promotedAt !== null, startedAt,
    });

    let settled = false;
    const finish = (ok, value) => {
      if (settled) return;
      settled = true;
      if (strategy === 'single-heap') runningTotal -= 1;
      else pools.get(job.domain).running -= 1;

      if (ok) {
        job.resolve(value);
        const entry = dedup.get(job.key);
        // 只有幂等请求的成功结果进入窗口缓存；失败不缓存，允许后续重试。
        if (entry && entry.promise && isIdempotentMethod(job.method)) {
          entry.status = 'settled';
          entry.settledAt = clock();
          entry.result = value;
          entry.promise = null;
        }
      } else {
        job.reject(value);
        const entry = dedup.get(job.key);
        if (entry && entry.promise) dedup.delete(job.key);
      }
      emit({ type: 'finish', seq: job.seq, key: job.key, at: clock(), ok });
      pump();
    };

    // 执行体同步抛错 / reject 都收敛为任务失败
    Promise.resolve()
      .then(() => job.fn({}))
      .then((v) => finish(true, v), (e) => finish(false, e));
  }

  return {
    request,
    /** 手动跑一次老化扫描 + 派发（注入假时钟做确定性测试时用；真实运行由入队/完成自动触发）。 */
    tick: () => pump(),
    /** 高优先级到达时间序列（自适应阈值估计用）。 */
    highArrivalTimes: () => [...highArrivalTimes],
    get stats() { return { ...stats, peakWaiting }; },
    get orderLog() { return orderLog; },
    get waitingCount() { return waitingJobs.size; },
    get runningCount() {
      return strategy === 'single-heap'
        ? runningTotal
        : [...pools.values()].reduce((s, p) => s + p.running, 0);
    },
    get heapSizes() {
      return strategy === 'single-heap'
        ? { global: globalHeap.size }
        : Object.fromEntries([...domainHeaps.entries()].map(([k, h]) => [k, h.size]));
    },
    dedupEntries() {
      return Object.fromEntries([...dedup.entries()].map(([k, v]) => [k, { status: v.status }]));
    },
  };
}
