
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import {
  PRIORITY,
  SCHED_RANK,
  CONCURRENCY_LIMIT,
  DEDUP_WINDOW_MS,
  PriorityHeap,
  createRequestQueue,
  isIdempotentMethod,
  dedupKeyOf,
  normalizeUrl,
  parseCacheControl,
  dedupWindowMsFromPolicy,
  meanArrivalGap,
  promoteThresholdFromStats,
} from '../src/request.mjs';
import {
  SCENARIO_REQUESTS,
  CALIBRATION,
  PROMOTE_THRESHOLD_MS,
  SCENARIO_DEDUP_WINDOW_MS,
  simulateTrace,
  runComparison,
  runsAreDeterministic,
} from '../src/scenario.mjs';

const benchPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../bench/queue-compare.mjs');

function fakeClock(start = 1000) {
  let t = start;
  return { now: () => t, advance(ms) { t += ms; return t; }, get t() { return t; } };
}

// 从回放时间线重建每个队列的并发峰值
function peakConcurrencyByQueue(report) {
  const seqQueue = new Map();
  for (const e of report.timeline) if (e.type === 'dispatch') seqQueue.set(e.seq, e.queue);
  const ops = [];
  for (const e of report.timeline) {
    if (e.type === 'dispatch') ops.push({ t: e.at, q: e.queue, d: 1, rank: 1 });
    if (e.type === 'complete') ops.push({ t: e.at, q: seqQueue.get(e.seq), d: -1, rank: 0 });
  }
  ops.sort((a, b) => (a.t - b.t) || (a.rank - b.rank)); // 同刻先减后增，峰值保守
  const cur = new Map();
  const peak = new Map();
  for (const op of ops) {
    cur.set(op.q, (cur.get(op.q) || 0) + op.d);
    peak.set(op.q, Math.max(peak.get(op.q) || 0, cur.get(op.q)));
  }
  return peak;
}

// ---------------------------------------------------------------------------
// 三个交付数字：必须由公式 / 缓存策略导出，且被测试钉住
// ---------------------------------------------------------------------------

test('数字 1：并发上限 = 题面浏览器并发上限 6', () => {
  assert.equal(CONCURRENCY_LIMIT, 6);
  // ±20% 容差带 [4.8, 7.2]，整数取值只能是 5/6/7；题面原文为 6
  assert.ok(6 >= 6 * 0.8 && 6 <= 6 * 1.2);
});

test('数字 2：提权阈值 = 高优先级平均到达间隔 × 队列深度 = 10ms × 10 = 100ms', () => {
  assert.equal(CALIBRATION.meanHighArrivalGapMs, 10);
  assert.equal(CALIBRATION.queueDepth, 10);
  assert.equal(PROMOTE_THRESHOLD_MS, 100);
  assert.equal(PROMOTE_THRESHOLD_MS, promoteThresholdFromStats(CALIBRATION));
  // 容差带 [80, 120]
  assert.ok(PROMOTE_THRESHOLD_MS >= 100 * 0.8 && PROMOTE_THRESHOLD_MS <= 100 * 1.2);

  // 公式本身的边界与校验
  assert.equal(promoteThresholdFromStats({ meanHighArrivalGapMs: 10, queueDepth: 0 }), 0);
  assert.equal(promoteThresholdFromStats({ meanHighArrivalGapMs: 0, queueDepth: 10 }), 0);
  assert.throws(() => promoteThresholdFromStats({ meanHighArrivalGapMs: -1, queueDepth: 3 }), RangeError);
  assert.throws(() => promoteThresholdFromStats({ meanHighArrivalGapMs: 10, queueDepth: 1.5 }), RangeError);

  // 8 个关键请求 at = 0,10,…,70
  const gaps = SCENARIO_REQUESTS
    .filter((r) => r.priority === PRIORITY.CRITICAL)
    .map((r) => r.at);
  assert.deepEqual(gaps, [0, 10, 20, 30, 40, 50, 60, 70]);
  assert.equal(meanArrivalGap(gaps), 10);
  assert.equal(meanArrivalGap([5]), 0);
});

test('数字 3：去重窗口由 cart/summary 的 Cache-Control max-age=60 导出 = 60000ms', () => {
  const cart = SCENARIO_REQUESTS.find((r) => r.id === 'c-cart');
  assert.equal(cart.cacheControl, 'public, max-age=60');
  assert.equal(SCENARIO_DEDUP_WINDOW_MS, 60_000);
  assert.equal(DEDUP_WINDOW_MS, 60_000);
  assert.equal(dedupWindowMsFromPolicy({ cacheControl: cart.cacheControl }), 60_000);
  // 容差带 [48000, 72000]
  assert.ok(SCENARIO_DEDUP_WINDOW_MS >= 60_000 * 0.8 && SCENARIO_DEDUP_WINDOW_MS <= 60_000 * 1.2);
});

test('缓存策略 → 去重窗口的取舍规则', () => {
  assert.equal(parseCacheControl('public, max-age=300').maxAgeMs, 300_000);
  assert.equal(dedupWindowMsFromPolicy({ cacheControl: 'public, max-age=10' }), 10_000);
  assert.equal(dedupWindowMsFromPolicy({ cacheControl: 'no-store' }), 0);
  assert.equal(dedupWindowMsFromPolicy({ cacheControl: 'no-cache, max-age=60' }), 0); // no-cache 要求回源校验
  assert.equal(dedupWindowMsFromPolicy({ maxAgeMs: 1_500 }), 1_500);               // 显式值等价 max-age
  assert.equal(dedupWindowMsFromPolicy({}), null);                                 // 无策略 → 用客户端默认
});

test('去重只对幂等方法生效；键 = 方法 + 归一化 URL', () => {
  for (const m of ['GET', 'HEAD', 'PUT', 'DELETE', 'OPTIONS', 'TRACE', 'get', 'Put']) {
    assert.equal(isIdempotentMethod(m), true, `${m} 应幂等`);
  }
  for (const m of ['POST', 'PATCH', 'CONNECT']) {
    assert.equal(isIdempotentMethod(m), false, `${m} 不应进去重门`);
  }
  assert.equal(
    dedupKeyOf({ method: 'get', url: 'https://a.test/x?b=2&a=1#frag' }),
    'GET https://a.test/x?b=2&a=1',
  );
  assert.equal(normalizeUrl('https://a.test/x#section'), 'https://a.test/x');
});

// ---------------------------------------------------------------------------
// 优先级堆：全序确定性 + 提权改序
// ---------------------------------------------------------------------------

test('PriorityHeap 按 (优先级, 序号) 弹出，同优先级按提交顺序', () => {
  const h = new PriorityHeap();
  h.push({ id: 'low' }, PRIORITY.BACKGROUND, 1);
  h.push({ id: 'crit2' }, PRIORITY.CRITICAL, 3);
  h.push({ id: 'norm' }, PRIORITY.NORMAL, 2);
  h.push({ id: 'crit1' }, PRIORITY.CRITICAL, 4);
  assert.deepEqual([h.pop().id, h.pop().id, h.pop().id, h.pop().id], ['crit2', 'crit1', 'norm', 'low']);
  assert.equal(h.pop(), undefined);
});

test('PriorityHeap.reprioritize 后堆序立即恢复（aging 提权）', () => {
  const h = new PriorityHeap();
  const e1 = h.push({ id: 'a' }, PRIORITY.BACKGROUND, 1);
  h.push({ id: 'b' }, PRIORITY.NORMAL, 2);
  h.push({ id: 'c' }, PRIORITY.NORMAL, 3);
  h.reprioritize(e1, PRIORITY.CRITICAL); // 低优先级等到超时 → 提到最高
  assert.deepEqual([h.pop().id, h.pop().id, h.pop().id], ['a', 'b', 'c']);
});

// ---------------------------------------------------------------------------
// 固定 20 请求序列的回放规格
// ---------------------------------------------------------------------------

test('场景序列形状：20 条 / 8 关键 / 4 域名 / 一对相同 URL 的 POST', () => {
  assert.equal(SCENARIO_REQUESTS.length, 20);
  assert.equal(SCENARIO_REQUESTS.filter((r) => r.priority === PRIORITY.CRITICAL).length, 8);
  const domains = new Set(SCENARIO_REQUESTS.map((r) => new URL(r.url).hostname));
  assert.deepEqual([...domains].sort(), ['analytics.shop.test', 'api.shop.test', 'cdn.shop.test', 'img.shop.test']);
  const orders = SCENARIO_REQUESTS.filter((r) => r.method === 'POST' && r.url === 'https://api.shop.test/v1/orders');
  assert.equal(orders.length, 2);
  assert.equal(orders[0].url, orders[1].url);
  assert.deepEqual(orders[0].body, orders[1].body); // 相同 URL+body 仍是两个独立动作
  // 重复 GET 对
  const cartGets = SCENARIO_REQUESTS.filter((r) => r.url === 'https://api.shop.test/v1/cart/summary' && r.method === 'GET');
  assert.equal(cartGets.length, 2);
});

test('single-heap 回放：6 并发上限不被突破；19 执行 + 1 窗口去重；两个 POST 都执行', () => {
  const r = simulateTrace(SCENARIO_REQUESTS, { strategy: 'single-heap', promoteAfterMs: PROMOTE_THRESHOLD_MS });
  assert.equal(r.totalRequests, 20);
  assert.equal(r.executed, 19);
  assert.equal(r.deduped, 1);
  assert.deepEqual(r.dedupHits.map((d) => [d.id, d.hit, d.coalescedWith]), [['d-cart2', 'window', 'c-cart']]);

  const peak = peakConcurrencyByQueue(r);
  assert.equal(peak.get('__global__'), CONCURRENCY_LIMIT); // 峰值恰好打满 6
  assert.ok([...peak.values()].every((v) => v <= CONCURRENCY_LIMIT));

  const dispatchedIds = r.timeline.filter((e) => e.type === 'dispatch').map((e) => e.id);
  assert.ok(dispatchedIds.includes('o-order1'));
  assert.ok(dispatchedIds.includes('o-order2'));
  assert.equal(dispatchedIds.filter((id) => id === 'o-order1' || id === 'o-order2').length, 2);
  assert.ok(!dispatchedIds.includes('d-cart2'), '被窗口去重的请求不占 worker');
});

test('aging：阈值 100ms 真实触发；提权进入 AGED 带且等待均 >= 阈值', () => {
  const aged = simulateTrace(SCENARIO_REQUESTS, { strategy: 'single-heap', promoteAfterMs: PROMOTE_THRESHOLD_MS });
  const none = simulateTrace(SCENARIO_REQUESTS, { strategy: 'single-heap', promoteAfterMs: null });

  assert.ok(aged.promotions.length >= 1);
  for (const p of aged.promotions) {
    assert.ok(p.waitedMs >= PROMOTE_THRESHOLD_MS, `提权等待 ${p.waitedMs} 应 >= ${PROMOTE_THRESHOLD_MS}`);
    const o = aged.order.find((x) => x.id === p.id);
    assert.equal(o.effPriority, SCHED_RANK.AGED); // 提权到 CRITICAL 与 NORMAL 之间的 AGED 带
    assert.equal(o.promoted, true);
  }

  // 不变量：所有原生关键请求的派发时刻都早于所有被提权任务（关键请求绝对优先）
  const startOf = new Map(aged.order.map((o) => [o.id, o.startAt]));
  const criticalIds = SCENARIO_REQUESTS.filter((r) => r.priority === PRIORITY.CRITICAL).map((r) => r.id);
  const promotedIds = aged.promotions.map((p) => p.id);
  const lastCriticalStart = Math.max(...criticalIds.map((id) => startOf.get(id)));
  const firstAgedStart = Math.min(...promotedIds.map((id) => startOf.get(id)));
  assert.ok(lastCriticalStart < firstAgedStart, `关键请求最晚 ${lastCriticalStart} 应早于提权任务最早 ${firstAgedStart}`);

  // 反饿死效果：原本最低的 b-avatar（P2）在老化后比不老化提前约 60ms 派发
  const noneStart = new Map(none.order.map((o) => [o.id, o.startAt]));
  assert.ok(startOf.get('b-avatar') + 30 < noneStart.get('b-avatar'),
    `b-avatar 老化后 ${startOf.get('b-avatar')} 应明显早于不老化 ${noneStart.get('b-avatar')}`);
});

test('aging 带优先级：超时的后台任务越过尚未超时的普通任务', () => {
  // 单 worker：关键任务 A 占住 worker 到 t=200；
  // 后台 B 在 t=0 入队，阈值 100 → t=150 的事件扫描时已等待 150，提权进 AGED；
  // 普通 C 在 t=150 才到达（未超时，仍在 NORMAL 带）。
  const trace = [
    { id: 'A-crit', priority: PRIORITY.CRITICAL, method: 'GET', url: 'https://a.test/A', at: 0, serviceMs: 200 },
    { id: 'B-bg', priority: PRIORITY.BACKGROUND, method: 'GET', url: 'https://a.test/B', at: 0, serviceMs: 10 },
    { id: 'C-norm', priority: PRIORITY.NORMAL, method: 'GET', url: 'https://a.test/C', at: 150, serviceMs: 10 },
  ];
  const r = simulateTrace(trace, { strategy: 'single-heap', concurrency: 1, promoteAfterMs: 100 });
  assert.deepEqual(r.promotions.map((p) => p.id), ['B-bg']);
  assert.deepEqual(r.order.map((o) => o.id), ['A-crit', 'B-bg', 'C-norm']);
  const b = r.order.find((o) => o.id === 'B-bg');
  const c = r.order.find((o) => o.id === 'C-norm');
  assert.equal(b.effPriority, SCHED_RANK.AGED);
  assert.equal(c.effPriority, SCHED_RANK.NORMAL);
  assert.ok(b.startAt < c.startAt); // 提权的 B 越过未提权的 C
});

test('优先级确实重排：关键请求在拥塞时先于早提交的低优先级请求派发', () => {
  const r = simulateTrace(SCENARIO_REQUESTS, { strategy: 'single-heap', promoteAfterMs: null });
  const at = new Map(r.order.map((o) => [o.id, o.startAt]));
  // c-product（seq6, P0, at=20）在 t=36 才拿到 worker；
  // 但它一旦进入等待队列，就排在所有 P1/P2 前面：
  // 它的派发早于同刻之后排队的 n-rec（P1）/ b-avatar（P2）
  assert.ok(at.get('c-product') < at.get('n-rec'));
  assert.ok(at.get('c-product') < at.get('b-avatar'));
  assert.ok(at.get('c-reviews') < at.get('o-order1'));
});

test('确定性：同一序列跑两次，两种队列的执行顺序逐拍一致', () => {
  const det = runsAreDeterministic();
  assert.equal(det['single-heap'].identical, true);
  assert.equal(det['per-domain'].identical, true);

  const a = simulateTrace(SCENARIO_REQUESTS, { strategy: 'single-heap', promoteAfterMs: PROMOTE_THRESHOLD_MS });
  const b = simulateTrace(SCENARIO_REQUESTS, { strategy: 'single-heap', promoteAfterMs: PROMOTE_THRESHOLD_MS });
  assert.deepEqual(a.order, b.order);
  assert.deepEqual(a.promotions, b.promotions);
  assert.deepEqual(a.dedupHits, b.dedupHits);
  assert.equal(a.orderSignature, b.orderSignature);

  // 序列对象被冻结，回放不修改输入
  assert.ok(Object.isFrozen(SCENARIO_REQUESTS));
});

test('去重窗口边界：age <= window 命中，越过窗口重新请求', () => {
  const mk = (at) => ({
    id: `g${at}`, priority: PRIORITY.NORMAL, method: 'GET',
    url: 'https://api.test/v1/fresh', at, serviceMs: 10, cacheControl: 'public, max-age=1', // 窗口 1000ms
  });
  const r = simulateTrace([mk(0), mk(1010), mk(1011)], { strategy: 'single-heap', promoteAfterMs: null });
  assert.equal(r.executed, 2);                 // g0 与 g1011 真正执行
  assert.equal(r.deduped, 1);
  assert.deepEqual(r.dedupHits.map((d) => [d.id, d.hit]), [['g1010', 'window']]); // 恰好 1000ms 边界仍命中
});

test('no-store 接口窗口为 0，但同刻 in-flight 合并仍生效；相同 POST 同刻也不合并', () => {
  const get = (id, at) => ({
    id, priority: PRIORITY.BACKGROUND, method: 'GET',
    url: 'https://analytics.test/collect?e=x', at, serviceMs: 50, cacheControl: 'no-store',
  });
  const rGet = simulateTrace([get('g1', 0), get('g2', 0)], { strategy: 'single-heap', promoteAfterMs: null });
  assert.equal(rGet.executed, 1);
  assert.equal(rGet.dedupHits[0].hit, 'inflight');

  const post = (id) => ({
    id, priority: PRIORITY.BACKGROUND, method: 'POST',
    url: 'https://api.test/v1/orders', at: 0, serviceMs: 50, body: {},
  });
  const rPost = simulateTrace([post('p1'), post('p2')], { strategy: 'single-heap', promoteAfterMs: null });
  assert.equal(rPost.executed, 2);
  assert.equal(rPost.deduped, 0);
});

// ---------------------------------------------------------------------------
// 两种队列架构：各算一次队头阻塞时长，按时长排序选择
// ---------------------------------------------------------------------------

test('架构对照：single-heap HOL=1548ms，per-domain HOL=420ms，排序选 per-domain', () => {
  const cmp = runComparison();
  assert.deepEqual(cmp.numbers, {
    concurrencyLimit: 6,
    highArrivalGapMs: 10,
    calibratedQueueDepth: 10,
    promoteThresholdMs: 100,
    dedupWindowMs: 60_000,
  });

  const single = cmp.runs.find((r) => r.key === 'single-heap').report;
  const domain = cmp.runs.find((r) => r.key === 'per-domain').report;

  // 钉住由仿真算出的队头阻塞时长（DESIGN.md 与 bench 输出同值）
  assert.equal(single.hol.holBlockMs, 1548);
  assert.equal(domain.hol.holBlockMs, 420);
  assert.equal(single.hol.totalWaitMs, 1802);
  assert.equal(single.hol.maxWaitMs, 246);
  assert.ok(domain.hol.holBlockMs < single.hol.holBlockMs);
  assert.equal(cmp.ranked[0].key, 'per-domain');
  assert.equal(cmp.chosen.key, 'per-domain');
  assert.ok(cmp.ranked[0].holBlockMs <= cmp.ranked[1].holBlockMs);

  // 域名隔离：只有 8 个请求的 api 域（>6 连接）产生域内 HOL，其余域为 0
  const q = Object.fromEntries(domain.hol.perQueue.map((x) => [x.queue, x]));
  assert.equal(q['api.shop.test'].holBlockMs, 420);
  assert.equal(q['api.shop.test'].maxWaitMs, 50);
  assert.equal(q['cdn.shop.test'].holBlockMs, 0);
  assert.equal(q['img.shop.test'].holBlockMs, 0);
  assert.equal(q['analytics.shop.test'].holBlockMs, 0);

  // per-domain 每域并发不超过 6
  const peak = peakConcurrencyByQueue(domain);
  for (const [qid, p] of peak) assert.ok(p <= 6, `${qid} 峰值 ${p} > 6`);
});

test('bench 脚本可独立运行且末尾断言通过（三个数字与对照结论可复现）', () => {
  const out = execFileSync(process.execPath, [benchPath], { encoding: 'utf8' });
  assert.ok(out.includes('concurrencyLimit      = 6'));
  assert.ok(out.includes('promoteThresholdMs    = 100'));
  assert.ok(out.includes('dedupWindowMs         = 60000'));
  assert.ok(out.includes('1. per-domain   holBlockMs=420'));
  assert.ok(out.includes('全部断言通过'));
});

// ---------------------------------------------------------------------------
// 真实异步客户端 createRequestQueue（非仿真器）的行为
// ---------------------------------------------------------------------------

test('客户端：基本执行与统计', async () => {
  const q = createRequestQueue({ concurrency: 3 });
  const v = await q.request({ method: 'GET', url: 'https://a.test/x' }, async () => 42);
  assert.equal(v, 42);
  assert.equal(q.stats.executed, 1);
  assert.equal(q.stats.submitted, 1);
});

test('客户端：相同 GET 的 in-flight 合并只执行一次', async () => {
  const q = createRequestQueue();
  let calls = 0;
  const fn = async () => { calls += 1; await new Promise((r) => setTimeout(r, 5)); return 'same'; };
  const [a, b] = await Promise.all([
    q.request({ method: 'GET', url: 'https://a.test/k' }, fn),
    q.request({ method: 'GET', url: 'https://a.test/k' }, fn),
  ]);
  assert.equal(a, 'same');
  assert.equal(b, 'same');
  assert.equal(calls, 1);
  assert.equal(q.stats.dedupInflight, 1);
});

test('客户端：窗口内返回缓存结果，窗口过期后重新请求（假时钟）', async () => {
  const clock = fakeClock(10_000);
  const q = createRequestQueue({ clock: clock.now, dedupWindowMs: 1000 });
  let calls = 0;
  const fn = async () => { calls += 1; return `v${calls}`; };

  assert.equal(await q.request({ method: 'GET', url: 'https://a.test/w' }, fn), 'v1');
  clock.advance(500); // 距 settledAt 500ms，窗口内
  assert.equal(await q.request({ method: 'GET', url: 'https://a.test/w' }, fn), 'v1');
  assert.equal(calls, 1);
  assert.equal(q.stats.dedupWindow, 1);

  clock.advance(600); // 累计 1100ms > 1000ms，窗口过期
  assert.equal(await q.request({ method: 'GET', url: 'https://a.test/w' }, fn), 'v2');
  assert.equal(calls, 2);
});

test('客户端：两个相同 URL 的 POST 各自执行（去重只对幂等方法）', async () => {
  const q = createRequestQueue();
  let n = 0;
  const fn = async () => `order-${++n}`;
  const [a, b] = await Promise.all([
    q.request({ method: 'POST', url: 'https://api.test/v1/orders', body: { sku: 1 } }, fn),
    q.request({ method: 'POST', url: 'https://api.test/v1/orders', body: { sku: 1 } }, fn),
  ]);
  assert.deepEqual([a, b].sort(), ['order-1', 'order-2']);
  assert.equal(n, 2);
  assert.equal(q.stats.nonIdempotentBypassed, 2);
  assert.equal(q.stats.dedupInflight + q.stats.dedupWindow, 0);
});

test('客户端：并发=1 时关键请求在拥塞队列中越过先入队的低优先级请求', async () => {
  const q = createRequestQueue({ concurrency: 1, promoteAfterMs: Number.POSITIVE_INFINITY });
  let releaseA;
  const aGate = new Promise((r) => { releaseA = r; });
  q.request({ method: 'GET', url: 'https://a.test/A', priority: PRIORITY.NORMAL }, () => aGate);
  const pB = q.request({ method: 'GET', url: 'https://a.test/B', priority: PRIORITY.BACKGROUND }, () => 'B');
  const pC = q.request({ method: 'GET', url: 'https://a.test/C', priority: PRIORITY.CRITICAL }, () => 'C');

  const dispatchSeq = () => q.orderLog.filter((e) => e.type === 'dispatch').map((e) => e.seq);
  assert.deepEqual(dispatchSeq(), [1]); // A 占着唯一 worker

  releaseA();
  await Promise.all([pB, pC]);
  assert.deepEqual(dispatchSeq(), [1, 3, 2]); // A → 关键 C(seq3) → 后台 B(seq2)
  assert.equal(await pC, 'C');
  assert.equal(await pB, 'B');

  // 同样脚本在第二个客户端上跑，派发序号完全一致（客户端级确定性）
  const q2 = createRequestQueue({ concurrency: 1, promoteAfterMs: Number.POSITIVE_INFINITY });
  let releaseA2;
  const aGate2 = new Promise((r) => { releaseA2 = r; });
  q2.request({ method: 'GET', url: 'https://a.test/A', priority: PRIORITY.NORMAL }, () => aGate2);
  q2.request({ method: 'GET', url: 'https://a.test/B', priority: PRIORITY.BACKGROUND }, () => 'B');
  q2.request({ method: 'GET', url: 'https://a.test/C', priority: PRIORITY.CRITICAL }, () => 'C');
  releaseA2();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(
    q2.orderLog.filter((e) => e.type === 'dispatch').map((e) => e.seq),
    [1, 3, 2],
  );
});

test('客户端：假时钟下低优先级等待达到阈值被提权，派发事件带 promoted', async () => {
  const clock = fakeClock(0);
  const q = createRequestQueue({ clock: clock.now, concurrency: 1, promoteAfterMs: 100 });
  let releaseA;
  const aGate = new Promise((r) => { releaseA = r; });

  const pA = q.request({ method: 'GET', url: 'https://a.test/A', priority: PRIORITY.CRITICAL }, () => aGate);
  const pB = q.request({ method: 'GET', url: 'https://a.test/B', priority: PRIORITY.BACKGROUND }, () => 'B');

  clock.advance(100);
  q.tick(); // 老化扫描：B 等待恰好 100ms → 提权
  assert.equal(q.stats.promotions, 1);
  assert.equal(q.orderLog.some((e) => e.type === 'promote' && e.seq === 2), true);

  releaseA();
  await assert.doesNotReject(Promise.all([pA, pB]));
  const bDispatch = q.orderLog.find((e) => e.type === 'dispatch' && e.seq === 2);
  assert.equal(bDispatch.promoted, true);
  assert.equal(bDispatch.effPriority, SCHED_RANK.AGED);
  assert.equal(await pB, 'B');
});

test('客户端：per-domain 每域独立并发，慢域名的队头不阻塞其他域名派发', async () => {
  const q = createRequestQueue({ strategy: 'per-domain', domainConcurrency: 1 });
  let releaseSlow;
  const slowGate = new Promise((r) => { releaseSlow = r; });

  q.request({ method: 'GET', url: 'https://api.shop.test/slow', priority: PRIORITY.BACKGROUND }, () => slowGate);
  q.request({ method: 'GET', url: 'https://cdn.shop.test/fast', priority: PRIORITY.NORMAL }, () => 'cdn-ok');
  q.request({ method: 'GET', url: 'https://img.shop.test/fast', priority: PRIORITY.NORMAL }, () => 'img-ok');

  const dispatches = q.orderLog.filter((e) => e.type === 'dispatch');
  assert.deepEqual(dispatches.map((e) => e.seq), [1, 2, 3]); // 三个域名各有 worker，全部立即派发
  assert.equal(q.runningCount, 3);
  assert.equal(q.heapSizes['api.shop.test'], 0);

  releaseSlow();
  await new Promise((r) => setTimeout(r, 10));
});

test('客户端：失败的幂等请求不写入窗口缓存，后续请求重新执行', async () => {
  const q = createRequestQueue({ dedupWindowMs: 60_000 });
  let n = 0;
  const fn = async () => {
    n += 1;
    if (n === 1) throw new Error('boom');
    return 'recovered';
  };
  await assert.rejects(q.request({ method: 'GET', url: 'https://a.test/flaky' }, fn), /boom/);
  const v = await q.request({ method: 'GET', url: 'https://a.test/flaky' }, fn);
  assert.equal(v, 'recovered');
  assert.equal(n, 2);
});
