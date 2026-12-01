
// 首屏 20 请求场景：确定性请求序列 + 虚拟时钟回放引擎 + 两种队列架构对照。
//
// 这个模块是本题的「可执行规格」：
//   - SCENARIO_REQUESTS 是题面那个页面的固定请求序列（20 条），
//     每条带到达时刻、优先级、方法、URL、服务时长、接口缓存策略；
//   - simulateTrace 是无随机、无真实定时器的离散事件回放，
//     调度规则与 request.mjs 的 createRequestQueue 完全同构
//     （同一个 PriorityHeap、同一套 aging、同一个幂等去重门）；
//   - 三个交付数字都由代码从序列/策略导出，而不是手写：
//       CONCURRENCY_LIMIT      = 6（题面给定的浏览器并发上限，request.mjs）
//       PROMOTE_THRESHOLD_MS   = 高优先级平均到达间隔 × 校准队列深度
//       DEDUP_WINDOW_MS        = 重复请求接口的 Cache-Control max-age（60s）
//   - runComparison 分别回放 single-heap / per-domain，各算一次
//     队头阻塞时长 holBlockMs，按时长升序选出架构。

import {
  PRIORITY,
  CONCURRENCY_LIMIT,
  DEDUP_WINDOW_MS,
  SCHED_RANK,
  schedRankForPriority,
  PriorityHeap,
  isIdempotentMethod,
  dedupWindowMsFromPolicy,
  domainOf,
  meanArrivalGap,
  promoteThresholdFromStats,
} from './request.mjs';

export { PRIORITY, CONCURRENCY_LIMIT, DEDUP_WINDOW_MS };

/**
 * 固定请求序列（同一序列跑两次必须得到同一执行顺序）。
 *
 * 这是一次首屏会话的 20 个请求：开头是页面一次 fan-out 触发的突发
 * （19 个请求在 0–70ms 内进入队列，随后购物车抽屉在 t=200 重复拉取），
 * 其中还包含两个相同 URL 的下单 POST。
 *
 * 设计要点（都是为了让机制可被检验，而非拍数）：
 *  - 数组顺序（seq）是页面调用 request() 的提交顺序，刻意不按优先级排列
 *    （埋点/图册等低优先级请求可能先发出），队列必须靠堆重排出首屏关键请求；
 *  - 8 个 CRITICAL 的 at 落在 0,10,…,70 网格 → 高优先级平均到达间隔恰为 10ms；
 *  - priority: 0 首屏关键 / 1 普通 / 2 后台；
 *  - serviceMs 是固定模拟耗时（无随机）；cacheControl 是接口缓存策略，
 *    去重窗口由它导出；两个 /v1/orders POST 方法非幂等，不去重。
 */
export const SCENARIO_REQUESTS = Object.freeze([
  // seq 1：页面脚本顶部先发的埋点（低优先级，提交最早）
  { id: 'b-pv', label: '埋点 page_view', priority: PRIORITY.BACKGROUND, method: 'GET',
    url: 'https://analytics.shop.test/collect?e=page_view', at: 2, serviceMs: 40,
    cacheControl: 'no-store' },
  // seq 2：预加载的图册 2（普通）
  { id: 'n-gallery2', label: '商品图册 2', priority: PRIORITY.NORMAL, method: 'GET',
    url: 'https://img.shop.test/p/p-1001/gallery-2.webp', at: 4, serviceMs: 180,
    cacheControl: 'public, max-age=604800' },
  // seq 3：首屏样式（关键；关键到达网格第 1 拍 t=0）
  { id: 'c-css', label: '首屏样式 app.css（hash）', priority: PRIORITY.CRITICAL, method: 'GET',
    url: 'https://cdn.shop.test/assets/app.a1b2.css', at: 0, serviceMs: 50,
    cacheControl: 'public, max-age=31536000, immutable' },
  // seq 4：首屏脚本（关键，t=10）
  { id: 'c-js', label: '首屏脚本 app.js（hash）', priority: PRIORITY.CRITICAL, method: 'GET',
    url: 'https://cdn.shop.test/assets/app.c3d4.js', at: 10, serviceMs: 150,
    cacheControl: 'public, max-age=31536000, immutable' },
  // seq 5：前端错误上报（POST 写请求，不去重）
  { id: 'b-errlog', label: '前端错误上报（POST）', priority: PRIORITY.BACKGROUND, method: 'POST',
    url: 'https://analytics.shop.test/collect?e=error', at: 6, serviceMs: 30,
    body: { event: 'render-error' } },
  // seq 6：商品详情主数据（关键，t=20；与 b-scroll 同一时刻，seq 小者先入堆）
  { id: 'c-product', label: '商品详情主数据', priority: PRIORITY.CRITICAL, method: 'GET',
    url: 'https://api.shop.test/v1/products/p-1001', at: 20, serviceMs: 120,
    cacheControl: 'public, max-age=30' },
  // seq 7：图册 3（普通）
  { id: 'n-gallery3', label: '商品图册 3', priority: PRIORITY.NORMAL, method: 'GET',
    url: 'https://img.shop.test/p/p-1001/gallery-3.webp', at: 8, serviceMs: 160,
    cacheControl: 'public, max-age=604800' },
  // seq 8：主图 hero（LCP，关键，t=30）
  { id: 'c-hero', label: '主图 hero.webp（LCP）', priority: PRIORITY.CRITICAL, method: 'GET',
    url: 'https://img.shop.test/p/p-1001/hero.webp', at: 30, serviceMs: 220,
    cacheControl: 'public, max-age=604800' },
  // seq 9：购物车摘要（关键，t=40；去重窗口 60s 的策略来源）
  { id: 'c-cart', label: '购物车角标摘要（去重窗口的策略来源）', priority: PRIORITY.CRITICAL, method: 'GET',
    url: 'https://api.shop.test/v1/cart/summary', at: 40, serviceMs: 80,
    cacheControl: 'public, max-age=60' },
  // seq 10：猜你喜欢（普通，早于其关键请求提交）
  { id: 'n-rec', label: '猜你喜欢推荐', priority: PRIORITY.NORMAL, method: 'GET',
    url: 'https://api.shop.test/v1/recommendations?product=p-1001', at: 12, serviceMs: 200,
    cacheControl: 'public, max-age=120' },
  // seq 11：用户头像（后台）
  { id: 'b-avatar', label: '用户头像', priority: PRIORITY.BACKGROUND, method: 'GET',
    url: 'https://img.shop.test/p/avatar/u-88.png', at: 14, serviceMs: 80,
    cacheControl: 'public, max-age=86400' },
  // seq 12：首屏评价（关键，t=50）
  { id: 'c-reviews', label: '首屏评价列表', priority: PRIORITY.CRITICAL, method: 'GET',
    url: 'https://api.shop.test/v1/reviews?product=p-1001&page=1', at: 50, serviceMs: 140,
    cacheControl: 'public, max-age=300' },
  // seq 13：库存配送（普通）
  { id: 'n-inventory', label: '库存与配送时效', priority: PRIORITY.NORMAL, method: 'GET',
    url: 'https://api.shop.test/v1/inventory?p-1001', at: 16, serviceMs: 60,
    cacheControl: 'public, max-age=10' },
  // seq 14：品牌字体（关键，t=60）
  { id: 'c-font', label: '品牌字体 woff2', priority: PRIORITY.CRITICAL, method: 'GET',
    url: 'https://cdn.shop.test/assets/fonts/brand.woff2', at: 60, serviceMs: 70,
    cacheControl: 'public, max-age=2592000' },
  // seq 15：vendor chunk（普通）
  { id: 'n-vendor', label: '第三方 vendor chunk', priority: PRIORITY.NORMAL, method: 'GET',
    url: 'https://cdn.shop.test/assets/chunk-vendor.e5f6.js', at: 18, serviceMs: 170,
    cacheControl: 'public, max-age=31536000, immutable' },
  // seq 16：滚动埋点（后台；与 c-product 同刻到达）
  { id: 'b-scroll', label: '埋点 scroll_25', priority: PRIORITY.BACKGROUND, method: 'GET',
    url: 'https://analytics.shop.test/collect?e=scroll_25', at: 20, serviceMs: 40,
    cacheControl: 'no-store' },
  // seq 17：首屏促销条（关键，t=70，关键网格末拍）
  { id: 'c-promo', label: '首屏促销条', priority: PRIORITY.CRITICAL, method: 'GET',
    url: 'https://api.shop.test/v1/promotions/active', at: 70, serviceMs: 90,
    cacheControl: 'public, max-age=60' },
  // seq 18：下单第 1 单（POST；与下一单 URL/body 完全相同，仍是两个独立动作）
  { id: 'o-order1', label: '下单 POST（第 1 单）', priority: PRIORITY.BACKGROUND, method: 'POST',
    url: 'https://api.shop.test/v1/orders', at: 22, serviceMs: 260,
    body: { sku: 'p-1001', qty: 1 } },
  // seq 19：下单第 2 单（相同 URL/body 的 POST；去重不得吃掉它）
  { id: 'o-order2', label: '下单 POST（相同 URL/body，第 2 个独立动作）', priority: PRIORITY.BACKGROUND, method: 'POST',
    url: 'https://api.shop.test/v1/orders', at: 24, serviceMs: 260,
    body: { sku: 'p-1001', qty: 1 } },
  // seq 20：购物车抽屉挂载，重复拉 cart/summary（t=200，c-cart 早已完成 → 窗口去重）
  { id: 'd-cart2', label: '购物车抽屉重复拉取 cart/summary', priority: PRIORITY.NORMAL, method: 'GET',
    url: 'https://api.shop.test/v1/cart/summary', at: 200, serviceMs: 80,
    cacheControl: 'public, max-age=60' },
]);

/** 高优先级请求的平均到达间隔（ms）。 */
export const HIGH_PRIORITY_ARRIVAL_GAP_MS = meanArrivalGap(
  SCENARIO_REQUESTS.filter((r) => r.priority === PRIORITY.CRITICAL).map((r) => r.at),
);

/** 去重窗口：取重复接口 cart/summary 的缓存策略导出值（= 60000ms）。 */
export const SCENARIO_DEDUP_WINDOW_MS = dedupWindowMsFromPolicy({
  cacheControl: SCENARIO_REQUESTS.find((r) => r.id === 'c-cart').cacheControl,
});

// ---------------------------------------------------------------------------
// 虚拟时钟离散事件回放
// ---------------------------------------------------------------------------

/**
 * 回放一条固定请求序列。纯确定性：同输入必同输出（可 JSON 序列化的报告）。
 *
 * @param {Array} requests SCENARIO_REQUESTS 同形数组
 * @param {object} opts
 * @param {number} opts.concurrency        single-heap 全局并发（默认 6）
 * @param {'single-heap'|'per-domain'} opts.strategy
 * @param {number} opts.domainConcurrency per-domain 每域并发（默认 6，浏览器每源上限）
 * @param {number|null} opts.promoteAfterMs 老化阈值；null/Infinity 关闭老化
 * @param {number} opts.defaultDedupWindowMs 无缓存策略接口的默认窗口
 */
export function simulateTrace(requests, opts = {}) {
  const {
    concurrency = CONCURRENCY_LIMIT,
    strategy = 'single-heap',
    domainConcurrency = CONCURRENCY_LIMIT,
    promoteAfterMs = null,
    defaultDedupWindowMs = DEDUP_WINDOW_MS,
  } = opts;

  const jobs = requests.map((r, i) => ({
    ...r,
    seq: i + 1, // 提交序号 = 序列位置；同优先级的最终tiebreak
    status: 'pending',
    queueId: null,
    enqueuedAt: null,
    startAt: null,
    endAt: null,
    effPriority: schedRankForPriority(r.priority),
    promotedAt: null,
    coalescedWith: null,
    dedupHit: null,
    heapEntry: null,
  }));
  const byId = new Map(jobs.map((j) => [j.id, j]));

  // 事件：{ t, kind:'arrive'|'complete', rank(complete=0 先于 arrive=1), seq, jobId }
  const events = [];
  for (const j of jobs) {
    events.push({ t: j.at, kind: 'arrive', rank: 1, seq: j.seq, jobId: j.id });
  }

  const heaps = new Map();   // queueId -> PriorityHeap
  const poolRunning = new Map(); // queueId -> 当前运行数
  const dedupState = new Map();   // key -> { canonicalId, status, settledAt, windowMs }
  const policyWindowByKey = new Map();

  const timeline = [];
  const promotions = [];
  const dedupHits = [];
  const starts = [];
  let t = 0;
  let peakWaiting = 0;
  let guard = 0;

  const queueIdOf = (job) => (strategy === 'single-heap' ? '__global__' : domainOf(job.url));

  const windowFor = (job, key) => {
    if (policyWindowByKey.has(key)) return policyWindowByKey.get(key);
    const fromPolicy = dedupWindowMsFromPolicy({ cacheControl: job.cacheControl, maxAgeMs: job.maxAgeMs });
    const w = fromPolicy === null ? defaultDedupWindowMs : fromPolicy;
    policyWindowByKey.set(key, w);
    return w;
  };

  while (events.length > 0) {
    if (++guard > 100000) throw new Error('simulation event loop did not terminate');
    events.sort((a, b) => (a.t - b.t) || (a.rank - b.rank) || (a.seq - b.seq));
    t = events[0].t;

    const batch = [];
    while (events.length && events[0].t === t) batch.push(events.shift());

    // ---- 同一时刻：先处理完成（释放 worker / 结算去重缓存），再处理到达 ----
    for (const ev of batch) {
      const job = byId.get(ev.jobId);
      if (ev.kind === 'complete') {
        job.status = 'done';
        job.endAt = t;
        poolRunning.set(job.queueId, (poolRunning.get(job.queueId) || 0) - 1);
        const ds = dedupState.get(job.key ?? dedupKey(job));
        if (ds && ds.canonicalId === job.id && ds.status === 'inflight') {
          ds.status = 'settled';
          ds.settledAt = t;
        }
        timeline.push({ type: 'complete', seq: job.seq, id: job.id, at: t });
        continue;
      }

      // arrive
      job.arrivedAt = t;
      const key = `${job.method.toUpperCase()} ${job.url}`;
      job.key = key;

      // 去重门：只对幂等方法
      if (isIdempotentMethod(job.method)) {
        const win = windowFor(job, key);
        const ds = dedupState.get(key);
        let hit = null;
        if (ds) {
          if (ds.status === 'inflight') hit = 'inflight';
          else if (win > 0 && t - ds.settledAt <= win) hit = 'window';
        }
        if (hit) {
          job.status = 'deduped';
          job.coalescedWith = ds.canonicalId;
          job.dedupHit = hit;
          dedupHits.push({ id: job.id, seq: job.seq, key, hit, at: t, coalescedWith: ds.canonicalId });
          timeline.push({ type: 'dedup', seq: job.seq, id: job.id, hit, at: t, coalescedWith: ds.canonicalId });
          continue;
        }
        dedupState.set(key, { canonicalId: job.id, status: 'inflight', settledAt: null, windowMs: win });
      }

      // 入队
      job.status = 'waiting';
      job.enqueuedAt = t;
      job.effPriority = schedRankForPriority(job.priority);
      job.promotedAt = null;
      job.queueId = queueIdOf(job);
      if (!heaps.has(job.queueId)) heaps.set(job.queueId, new PriorityHeap());
      job.heapEntry = heaps.get(job.queueId).push(job, job.effPriority, job.seq, job.enqueuedAt);
      timeline.push({
        type: 'enqueue', seq: job.seq, id: job.id, at: t, queue: job.queueId,
        priority: job.priority, method: job.method, url: job.url,
      });
    }

    // 采样队列深度（等待中的任务数）
    let waitingNow = 0;
    for (const j of jobs) if (j.status === 'waiting') waitingNow += 1;
    peakWaiting = Math.max(peakWaiting, waitingNow);

    // ---- 老化提权：等待时长达到阈值的非关键任务提到 CRITICAL ----
    if (promoteAfterMs !== null && Number.isFinite(promoteAfterMs)) {
      for (const job of jobs) {
        if (job.status !== 'waiting') continue;
        if (job.priority === PRIORITY.CRITICAL || job.promotedAt !== null) continue;
        if (t - job.enqueuedAt >= promoteAfterMs) {
          job.promotedAt = t;
          job.effPriority = SCHED_RANK.AGED;
          promotions.push({
            id: job.id, seq: job.seq, queue: job.queueId,
            waitedMs: t - job.enqueuedAt, at: t,
          });
          const h = heaps.get(job.queueId);
          if (h && job.heapEntry) h.reprioritize(job.heapEntry, SCHED_RANK.AGED);
          timeline.push({ type: 'promote', seq: job.seq, id: job.id, at: t, waitedMs: t - job.enqueuedAt });
        }
      }
    }

    // ---- 派发：贪心填满空闲 worker；队列间按 queueId 字典序 ----
    const queueIds = strategy === 'single-heap' ? ['__global__'] : [...heaps.keys()].sort();
    for (const qid of queueIds) {
      const heap = heaps.get(qid);
      const limit = strategy === 'single-heap' ? concurrency : domainConcurrency;
      let free = limit - (poolRunning.get(qid) || 0);
      while (free > 0 && heap.size > 0) {
        const job = heap.pop();
        if (!job || job.status !== 'waiting') continue;
        job.status = 'running';
        job.startAt = t;
        poolRunning.set(qid, (poolRunning.get(qid) || 0) + 1);
        starts.push({
          id: job.id, seq: job.seq, at: t, queue: qid,
          priority: job.priority, effPriority: job.effPriority, promoted: job.promotedAt !== null,
          method: job.method, url: job.url, domain: domainOf(job.url),
        });
        events.push({ t: t + job.serviceMs, kind: 'complete', rank: 0, seq: job.seq, jobId: job.id });
        timeline.push({
          type: 'dispatch', seq: job.seq, id: job.id, at: t, queue: qid,
          priority: job.priority, effPriority: job.effPriority, promoted: job.promotedAt !== null,
        });
        free -= 1;
      }
    }
  }

  return buildReport({ jobs, starts, timeline, promotions, dedupHits, peakWaiting, strategy, opts });
}

function dedupKey(job) {
  return `${job.method.toUpperCase()} ${job.url}`;
}

/** 由回放结果计算队头阻塞指标。 */
function buildReport({ jobs, starts, timeline, promotions, dedupHits, peakWaiting, strategy, opts }) {
  const admitted = jobs.filter((j) => j.status !== 'deduped');
  const byQueue = new Map();
  for (const j of admitted) {
    if (!byQueue.has(j.queueId)) byQueue.set(j.queueId, []);
    byQueue.get(j.queueId).push(j);
  }

  const perQueue = [];
  let holBlockMs = 0;
  let totalWaitMs = 0;
  let maxWaitMs = 0;
  let headBlockedJobs = 0;

  for (const [qid, qjobs] of byQueue) {
    // 该队列所有任务的等待区间 [enqueuedAt, startAt]，合并成「队列有积压」的时间并集
    const intervals = qjobs
      .filter((j) => j.startAt !== null)
      .map((j) => [j.enqueuedAt, j.startAt])
      .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const union = [];
    for (const [s, e] of intervals) {
      if (e <= s) continue;
      const last = union[union.length - 1];
      if (last && s <= last[1]) last[1] = Math.max(last[1], e);
      else union.push([s, e]);
    }
    const overlapUnion = (s, e) => {
      let sum = 0;
      for (const [us, ue] of union) {
        const lo = Math.max(s, us);
        const hi = Math.min(e, ue);
        if (hi > lo) sum += hi - lo;
      }
      return sum;
    };

    let qHol = 0;
    let qWait = 0;
    let qMaxWait = 0;
    for (const j of qjobs) {
      if (j.startAt === null) continue;
      const w = j.startAt - j.enqueuedAt;
      qWait += w;
      qMaxWait = Math.max(qMaxWait, w);
      // 队头阻塞时长：该任务作为队头被服务的区间里，同队列仍有等待者的时长
      const hol = overlapUnion(j.startAt, j.endAt);
      qHol += hol;
      if (hol > 0) headBlockedJobs += 1;
    }
    holBlockMs += qHol;
    totalWaitMs += qWait;
    maxWaitMs = Math.max(maxWaitMs, qMaxWait);
    perQueue.push({ queue: qid, jobs: qjobs.length, holBlockMs: qHol, totalWaitMs: qWait, maxWaitMs: qMaxWait });
  }
  perQueue.sort((a, b) => a.queue.localeCompare(b.queue));

  const order = starts
    .slice()
    .sort((a, b) => a.at - b.at || a.seq - b.seq)
    .map((s) => ({ seq: s.seq, id: s.id, startAt: s.at, queue: s.queue, effPriority: s.effPriority, promoted: s.promoted }));

  const makespan = Math.max(...jobs.map((j) => (j.status === 'done' ? j.endAt : 0)));

  return {
    strategy,
    opts: { concurrency: opts.concurrency ?? CONCURRENCY_LIMIT, domainConcurrency: opts.domainConcurrency ?? CONCURRENCY_LIMIT, promoteAfterMs: opts.promoteAfterMs ?? null },
    totalRequests: jobs.length,
    executed: jobs.filter((j) => j.status === 'done').length,
    deduped: dedupHits.length,
    dedupHits,
    promotions,
    peakWaiting,
    order,
    orderSignature: order.map((o) => o.id).join('>'),
    timeline,
    hol: { holBlockMs, totalWaitMs, maxWaitMs, headBlockedJobs, perQueue },
    makespanMs: makespan,
  };
}

// ---------------------------------------------------------------------------
// 三个数字的校准与两种架构对照
// ---------------------------------------------------------------------------

/**
 * 校准提权阈值：
 *   1) 高优先级平均到达间隔 Āt（序列固定 = 10ms）；
 *   2) 用「不老化」的单次回放测量单队列峰值深度 Q（老化只改顺序不改深度）；
 *   3) T = Āt × Q。
 */
export function calibratePromoteThreshold(requests = SCENARIO_REQUESTS) {
  const gap = meanArrivalGap(
    requests.filter((r) => r.priority === PRIORITY.CRITICAL).map((r) => r.at),
  );
  const calibration = simulateTrace(requests, { strategy: 'single-heap', promoteAfterMs: null });
  const queueDepth = calibration.peakWaiting;
  const threshold = promoteThresholdFromStats({ meanHighArrivalGapMs: gap, queueDepth });
  return { meanHighArrivalGapMs: gap, queueDepth, promoteThresholdMs: threshold };
}

/** 模块加载即校准：导出的阈值常量就是公式在固定序列上的输出（测试可复算）。 */
export const CALIBRATION = calibratePromoteThreshold();
export const PROMOTE_THRESHOLD_MS = CALIBRATION.promoteThresholdMs;

/**
 * 跑两种队列架构各一次（同一序列、同一阈值、同一并发口径），
 * 各算一次队头阻塞时长，按 holBlockMs 升序给出选择。
 */
export function runComparison(requests = SCENARIO_REQUESTS, thresholdMs = PROMOTE_THRESHOLD_MS) {
  const single = simulateTrace(requests, {
    strategy: 'single-heap',
    concurrency: CONCURRENCY_LIMIT,
    promoteAfterMs: thresholdMs,
  });
  const perDomain = simulateTrace(requests, {
    strategy: 'per-domain',
    domainConcurrency: CONCURRENCY_LIMIT,
    promoteAfterMs: thresholdMs,
  });

  const runs = [
    { key: 'single-heap', label: '单一队列 + 优先级堆（全局并发 6）', report: single, holBlockMs: single.hol.holBlockMs },
    { key: 'per-domain', label: '按域名分多条队列（每域并发 6）', report: perDomain, holBlockMs: perDomain.hol.holBlockMs },
  ];
  const ranked = [...runs].sort((a, b) => a.holBlockMs - b.holBlockMs || a.key.localeCompare(b.key));
  return {
    numbers: {
      concurrencyLimit: CONCURRENCY_LIMIT,
      highArrivalGapMs: CALIBRATION.meanHighArrivalGapMs,
      calibratedQueueDepth: CALIBRATION.queueDepth,
      promoteThresholdMs: PROMOTE_THRESHOLD_MS,
      dedupWindowMs: SCENARIO_DEDUP_WINDOW_MS,
    },
    runs,
    ranked,
    chosen: ranked[0],
  };
}

/** 两次回放的执行顺序是否逐拍一致（确定性要求）。 */
export function runsAreDeterministic(requests = SCENARIO_REQUESTS, thresholdMs = PROMOTE_THRESHOLD_MS) {
  const out = {};
  for (const strategy of ['single-heap', 'per-domain']) {
    const a = simulateTrace(requests, { strategy, promoteAfterMs: thresholdMs });
    const b = simulateTrace(requests, { strategy, promoteAfterMs: thresholdMs });
    out[strategy] = {
      identical: a.orderSignature === b.orderSignature && JSON.stringify(a.order) === JSON.stringify(b.order),
      signature: a.orderSignature,
    };
  }
  return out;
}
