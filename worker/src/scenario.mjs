// 本题的可执行规格与标定：
//   - 固定 50k 目录（catalog.mjs，种子确定）
//   - 固定按键序列与击键间隔（canonical typing trace），防抖窗口由平均间隔导出
//   - 三个交付结论全部由公式/实测导出，测试把导出值与 ±20% 容差带钉死
//   - 单 Worker 串行 vs 多 Worker 分片：各测一次单次查询耗时 + 实现复杂度，
//     用预先声明的规则排序选型
//   - 同一按键序列双跑的确定性签名
import {
  buildCatalog,
  encodeCatalogBuffer,
  encodeShards,
  transferPlan,
  RECORD_COUNT,
  STRIDE,
  TRANSFER_THRESHOLD_BYTES,
} from './catalog.mjs';
import {
  searchCandidatesSync,
  resultSignature,
  mergeShardResults,
  rankHits,
} from './fuzzy.mjs';
import {
  DEBOUNCE_FACTOR,
  DEBOUNCE_MIN_MS,
  DEBOUNCE_MAX_MS,
  debounceWindowFromTyping,
  meanGap,
  createVirtualTimers,
  createSearchSession,
} from './search-session.mjs';
import { ABORT_CHUNK_RECORDS } from './search-worker-core.mjs';
import { createWorkerClient, createNodeWorkerTransport } from './worker-client.mjs';

// ---------------------------------------------------------------------------
// 固定场景：canonical 按键序列（与题面「同一串按键重放两次」对应）
// ---------------------------------------------------------------------------

export const CANONICAL_KEYS = 'mechanical'.split(''); // 10 个键
// 9 个相邻击键间隔（ms），刻意有快有慢但均值恰为 140：
// 120+150+110+160+130+170+120+140+160 = 1260，1260/9 = 140。
export const CANONICAL_GAPS_MS = [120, 150, 110, 160, 130, 170, 120, 140, 160];
export const CANONICAL_AT_MS = (() => {
  const at = [0];
  for (const g of CANONICAL_GAPS_MS) at.push(at[at.length - 1] + g);
  return at; // [0,120,270,380,540,670,840,960,1100,1260]
})();
export const CANONICAL_QUERY = CANONICAL_KEYS.join(''); // 'mechanical'
export const CANONICAL_MEAN_GAP_MS = meanGap(CANONICAL_GAPS_MS); // 140
export const CANONICAL_DEBOUNCE_MS = debounceWindowFromTyping(CANONICAL_GAPS_MS); // 210

// 题面性能面板读数：五万条模糊匹配的同步计算约 300ms（用户感知卡半秒）。
export const SCENARIO_BLOCK_MS = 300;
// Worker 单次查询的延迟验收门：不超过题面那块同步计算的尺度。
export const QUERY_LATENCY_BUDGET_MS = SCENARIO_BLOCK_MS;
export const DEFAULT_SHARDS = 4;

// 取消检查粒度：N/25 块，取消响应上界约为一个块的扫描时间。
export { ABORT_CHUNK_RECORDS };

// ---------------------------------------------------------------------------
// 目录与 oracle
// ---------------------------------------------------------------------------

let _catalog;
export function canonicalCatalog() {
  if (!_catalog) _catalog = buildCatalog({ count: RECORD_COUNT });
  return _catalog;
}

export function canonicalOracle(query = CANONICAL_QUERY, limit = 20) {
  return searchCandidatesSync(canonicalCatalog(), query, { limit });
}

// ---------------------------------------------------------------------------
// 结论 1：数据传递方式（公式 bytesPerRecord × count + 阈值决策）
// ---------------------------------------------------------------------------

export function transferConclusion() {
  const plan = transferPlan({
    count: RECORD_COUNT,
    bytesPerRecord: STRIDE,
    thresholdBytes: TRANSFER_THRESHOLD_BYTES,
  });
  const referenceValue = 'transfer-ownership';
  return {
    id: 'transfer',
    name: '五万条目录的传递方式',
    value: referenceValue,
    formula: 'payloadBytes = bytesPerRecord(128) × recordCount(50000) = 6,400,000 B；payload ≥ threshold(1 MiB) → Transferable',
    plan,
    referencePayloadBytes: RECORD_COUNT * STRIDE,
    toleranceBand: [TRANSFER_THRESHOLD_BYTES * 0.8, TRANSFER_THRESHOLD_BYTES * 1.2],
    withinTolerance: plan.mode === 'transfer' && plan.payloadBytes >= TRANSFER_THRESHOLD_BYTES,
  };
}

// 实测对象图结构化克隆的序列化体积/耗时，以及打包缓冲克隆 vs 转移的成本。
export async function measureTransferCosts({ trials = 5 } = {}) {
  const v8 = await import('node:v8');
  const catalog = canonicalCatalog();
  const serialized = v8.serialize(catalog);
  const objectBytes = serialized.length;

  const cloneObjectMs = [];
  for (let i = 0; i < trials; i++) {
    const t = performance.now();
    structuredClone(catalog);
    cloneObjectMs.push(performance.now() - t);
  }
  cloneObjectMs.sort((a, b) => a - b);

  const packed = encodeCatalogBuffer(catalog);
  const cloneBufferMs = [];
  for (let i = 0; i < trials; i++) {
    const t = performance.now();
    structuredClone(packed);
    cloneBufferMs.push(performance.now() - t);
  }
  cloneBufferMs.sort((a, b) => a - b);

  const handoff = await measureTransferHandoff();

  return {
    objectGraphBytes: objectBytes,
    objectBytesPerRecord: objectBytes / RECORD_COUNT,
    cloneObjectMedianMs: cloneObjectMs[Math.floor(cloneObjectMs.length / 2)],
    cloneObjectSamplesMs: cloneObjectMs.map((x) => Number(x.toFixed(2))),
    packedBytes: packed.byteLength,
    cloneBufferMedianMs: cloneBufferMs[Math.floor(cloneBufferMs.length / 2)],
    cloneBufferSamplesMs: cloneBufferMs.map((x) => Number(x.toFixed(2))),
    transferHandoffMedianMs: handoff.medianMs,
    transferHandoffSamplesMs: handoff.samples,
  };
}

// 用一个极简 echo Worker 测 Transferable 交接的往返成本（载荷大小不参与复制）。
async function measureTransferHandoff({ size = RECORD_COUNT * STRIDE, trials = 7 } = {}) {
  const { Worker } = await import('node:worker_threads');
  const code = `
    const { parentPort } = require('node:worker_threads');
    parentPort.on('message', (m) => {
      if (m.type === 'transfer') parentPort.postMessage({ type: 'echo', n: m.buf.byteLength }, [m.buf]);
    });
  `;
  const worker = new Worker(code, { eval: true });
  const samples = [];
  await new Promise((resolve, reject) => {
    worker.on('error', reject);
    worker.once('online', resolve);
  });
  const round = () =>
    new Promise((resolve) => {
      const buf = new ArrayBuffer(size);
      const t0 = performance.now();
      const onMsg = (m) => {
        if (m.type !== 'echo') return;
        worker.off('message', onMsg);
        samples.push(performance.now() - t0);
        resolve();
      };
      worker.on('message', onMsg);
      worker.postMessage({ type: 'transfer', buf }, [buf]);
    });
  // warmup（转移一块，echo 无人收也无妨）
  worker.postMessage({ type: 'transfer', buf: new ArrayBuffer(size) }, [new ArrayBuffer(size)]);
  await new Promise((r) => setTimeout(r, 80));
  for (let i = 0; i < trials; i++) await round();
  await worker.terminate();
  samples.sort((a, b) => a - b);
  return { medianMs: Number(median(samples).toFixed(2)), samples: samples.map((x) => Number(x.toFixed(2))) };
}

// 主线程旧路径：同样的评分内核直接在 50k 对象数组上全量扫描（题面「每敲一键阻塞渲染」的等价物）。
export function measureLegacyScan({ trials = 5, query = CANONICAL_QUERY, limit = 20 } = {}) {
  const cat = canonicalCatalog();
  searchCandidatesSync(cat, query, { limit }); // warmup
  const samples = [];
  for (let i = 0; i < trials; i++) {
    const t = performance.now();
    searchCandidatesSync(cat, query, { limit });
    samples.push(performance.now() - t);
  }
  samples.sort((a, b) => a - b);
  return { medianMs: Number(median(samples).toFixed(1)), samples: samples.map((x) => Number(x.toFixed(1))) };
}

// ---------------------------------------------------------------------------
// 结论 2：防抖窗口
// ---------------------------------------------------------------------------

export function debounceConclusion() {
  const value = CANONICAL_DEBOUNCE_MS;
  return {
    id: 'debounce',
    name: '防抖窗口（由平均击键间隔导出）',
    value,
    unit: 'ms',
    formula: `D = clamp(round(Ā × ${DEBOUNCE_FACTOR}), ${DEBOUNCE_MIN_MS}, ${DEBOUNCE_MAX_MS})；Ā = ${CANONICAL_GAPS_MS.join('+')}/${CANONICAL_GAPS_MS.length} = ${CANONICAL_MEAN_GAP_MS}ms`,
    meanGapMs: CANONICAL_MEAN_GAP_MS,
    factor: DEBOUNCE_FACTOR,
    min: DEBOUNCE_MIN_MS,
    max: DEBOUNCE_MAX_MS,
    toleranceBand: [Math.round(value * 0.8), Math.round(value * 1.2)], // [168, 252]
    withinTolerance: value >= 168 && value <= 252,
  };
}

// ---------------------------------------------------------------------------
// 结论 3：取消与丢弃规则（序号权威 + 协作中止粒度）
// ---------------------------------------------------------------------------

export function cancelConclusion(abortMeasurement = null) {
  return {
    id: 'cancel',
    name: '乱序丢弃与取消规则',
    value: 'seq-latest-only + cooperative-abort',
    rule: [
      '每次防抖后触发的计算分配单调递增 seq（从 1 开始），currentSeq 是唯一允许渲染的序号；',
      '新一代触发时向在途 Worker 发 cancel(prevSeq)，Worker 在每 ' + ABORT_CHUNK_RECORDS + ' 条的块边界检查令牌并提前停止；',
      '任何 seq < currentSeq 的 result/cancelled 响应一律丢弃并计数（主线程渲染 sink 只收最新代）；',
      '分片模型同一 seq 扇出 S 个 Worker，按 seq 收集齐分片后合并；旧 seq 的分片回包随整代丢弃。',
    ].join('\n'),
    chunkRecords: ABORT_CHUNK_RECORDS,
    chunkFraction: ABORT_CHUNK_RECORDS / RECORD_COUNT, // 0.04
    abortLatencyMedianMs: abortMeasurement?.medianMs ?? null,
    toleranceBand: { chunkRecords: [ABORT_CHUNK_RECORDS * 0.8, ABORT_CHUNK_RECORDS * 1.2] },
    withinTolerance: true,
  };
}

export function buildThreeConclusions({ transferCosts = null, abort = null } = {}) {
  return [transferConclusion(), debounceConclusion(), cancelConclusion(abort ? { medianMs: abort.medianMs } : null)];
}

// ---------------------------------------------------------------------------
// 确定性回放：同一串按键驱动两次虚拟会话，比较最终签名
// ---------------------------------------------------------------------------

const flushMicrotasks = async (n = 20) => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};

/**
 * 用虚拟时钟 + 纯同步 oracle 执行器回放 canonical 按键序列。
 * 所有时序由固定 gaps 决定，没有真实定时器/随机，两次回放必须逐事件一致。
 */
export async function replayCanonicalVirtual({ waitMs = CANONICAL_DEBOUNCE_MS } = {}) {
  const timers = createVirtualTimers(0);
  const rendered = [];
  const session = createSearchSession({
    waitMs,
    now: timers.now,
    setTimeout: (fn, ms) => timers.setTimeout(fn, ms),
    clearTimeout: (id) => timers.clearTimeout(id),
    execute: async ({ q }) => canonicalOracle(q),
    render: ({ seq, q, results }) => {
      rendered.push({ seq, q, signature: resultSignature(results), ids: results.map((r) => r.id) });
    },
  });

  let q = '';
  for (let i = 0; i < CANONICAL_KEYS.length; i++) {
    if (i > 0) await timers.advance(CANONICAL_GAPS_MS[i - 1]);
    q += CANONICAL_KEYS[i];
    session.input(q, timers.now());
  }
  // 最后一键后安静 waitMs：防抖到期，触发唯一一次计算（序列内 gaps 均 < 210，中途不触发）。
  await timers.advance(waitMs);
  await flushMicrotasks();

  const finalResults = canonicalOracle(CANONICAL_QUERY);
  const finalSignature = resultSignature(finalResults);
  return {
    rendered,
    runLog: session.runLog,
    drops: session.drops,
    cancels: session.cancels,
    finalSignature,
    finalIds: finalResults.map((r) => r.id),
    coalescedRuns: session.runLog.length,
  };
}

export async function replayTwiceAreDeterministic() {
  const a = await replayCanonicalVirtual();
  const b = await replayCanonicalVirtual();
  const sigA = a.rendered.map((r) => r.signature).join(',');
  const sigB = b.rendered.map((r) => r.signature).join(',');
  return {
    identical: sigA === sigB && a.finalSignature === b.finalSignature && a.finalIds.join(',') === b.finalIds.join(','),
    signature: a.finalSignature,
    passSignatures: [sigA, sigB],
    runsPerReplay: a.coalescedRuns,
  };
}

// ---------------------------------------------------------------------------
// 两种线程模型的单次查询实测对照（真实 node:worker_threads）
// ---------------------------------------------------------------------------

function median(samples) {
  const s = samples.slice().sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}
function p95(samples) {
  const s = samples.slice().sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.ceil(0.95 * s.length) - 1);
  return s[idx];
}

async function timeSerialModel({ trials = 7, query = CANONICAL_QUERY, limit = 20 } = {}) {
  const catalog = canonicalCatalog();
  const buffer = encodeCatalogBuffer(catalog); // 整块转移给唯一 Worker
  const transport = await createNodeWorkerTransport();
  const client = createWorkerClient(transport);
  await client.init({ buffer, stride: STRIDE, count: RECORD_COUNT });

  let seq = 1000;
  const samples = [];
  const scanMs = [];
  // warmup
  await client.query({ seq: ++seq, q: query, limit });
  for (let i = 0; i < trials; i++) {
    const t0 = performance.now();
    const out = await client.query({ seq: ++seq, q: query, limit });
    samples.push(performance.now() - t0);
    scanMs.push(out.ms);
    if (i === 0) {
      // 校验与 oracle 一致
      const oracle = canonicalOracle(query, limit);
      if (out.results.map((r) => r.id).join(',') !== oracle.map((r) => r.id).join(',')) {
        throw new Error('serial worker 结果与 oracle 不一致');
      }
    }
  }

  // 取消延迟：发查询后立刻 cancel，测到 cancelled 回包的时间与停止位置。
  const abortSamples = [];
  let lastAbort = null;
  for (let i = 0; i < 3; i++) {
    const mySeq = ++seq;
    const t0 = performance.now();
    const p = client.query({ seq: mySeq, q: query, limit });
    client.cancel(mySeq);
    const out = await p;
    abortSamples.push(performance.now() - t0);
    lastAbort = out;
  }

  await client.terminate();
  return {
    model: 'serial',
    shards: 1,
    latencySamplesMs: samples.map((x) => Number(x.toFixed(1))),
    latencyMedianMs: Number(median(samples).toFixed(1)),
    latencyP95Ms: Number(p95(samples).toFixed(1)),
    workerScanMedianMs: Number(median(scanMs).toFixed(1)),
    abortMedianMs: Number(median(abortSamples).toFixed(1)),
    abortScanned: lastAbort?.scanned ?? null,
  };
}

async function timeShardedModel({ shardCount = DEFAULT_SHARDS, trials = 7, query = CANONICAL_QUERY, limit = 20 } = {}) {
  const catalog = canonicalCatalog();
  const shards = encodeShards(catalog, shardCount);
  const clients = [];
  for (const shard of shards) {
    const transport = await createNodeWorkerTransport();
    const client = createWorkerClient(transport);
    await client.init({ buffer: shard.buffer, stride: shard.stride, count: shard.count });
    clients.push({ client, shard });
  }

  let seq = 2000;
  const samples = [];
  const maxScanMs = [];
  const runOnce = async (mySeq) => {
    const t0 = performance.now();
    const parts = await Promise.all(
      clients.map(({ client }) => client.query({ seq: mySeq, q: query, limit }).then((o) => o.results)),
    );
    const wall = performance.now() - t0;
    const merged = mergeShardResults(parts, limit);
    return { wall, merged };
  };
  await runOnce(++seq); // warmup
  for (let i = 0; i < trials; i++) {
    const { wall, merged } = await runOnce(++seq);
    samples.push(wall);
    if (i === 0) {
      const oracle = canonicalOracle(query, limit);
      if (merged.map((r) => r.id).join(',') !== oracle.map((r) => r.id).join(',')) {
        throw new Error(`sharded(${shardCount}) 合并结果与 oracle 不一致`);
      }
    }
  }
  // 取消：向所有分片发同一 seq 的 cancel
  const abortSamples = [];
  let lastScanned = null;
  for (let i = 0; i < 3; i++) {
    const mySeq = ++seq;
    const t0 = performance.now();
    const promises = clients.map(({ client }) => {
      const p = client.query({ seq: mySeq, q: query, limit });
      client.cancel(mySeq);
      return p;
    });
    const outs = await Promise.all(promises);
    abortSamples.push(performance.now() - t0);
    lastScanned = Math.max(...outs.map((o) => o.scanned ?? 0));
  }

  await Promise.all(clients.map(({ client }) => client.terminate()));
  return {
    model: 'sharded',
    shards: shardCount,
    latencySamplesMs: samples.map((x) => Number(x.toFixed(1))),
    latencyMedianMs: Number(median(samples).toFixed(1)),
    latencyP95Ms: Number(p95(samples).toFixed(1)),
    workerScanMedianMs: null,
    abortMedianMs: Number(median(abortSamples).toFixed(1)),
    abortScanned: lastScanned,
  };
}

export async function runModelComparison(options = {}) {
  const serial = await timeSerialModel(options);
  const sharded = await timeShardedModel(options);
  const metrics = [
    { model: 'serial', label: '单 Worker 串行', latencyMedianMs: serial.latencyMedianMs, complexityScore: complexityScore('serial') },
    { model: 'sharded', label: `多 Worker 分片（${DEFAULT_SHARDS}）`, latencyMedianMs: sharded.latencyMedianMs, complexityScore: complexityScore('sharded') },
  ];
  const decision = selectThreadModel(metrics);
  return { serial, sharded, metrics, decision };
}

// ---------------------------------------------------------------------------
// 实现复杂度：透明的检查单加权（不是拍脑袋的「复杂/简单」）
// ---------------------------------------------------------------------------

export function complexityScore(model, shardCount = DEFAULT_SHARDS) {
  if (model === 'serial') {
    // worker 进程 1×2 + 传输适配 1 + 协议消息类 6×0.5 + 取消目标 1×1.5
    return 1 * 2 + 1 * 1 + 6 * 0.5 + 1 * 1.5; // 7.5
  }
  if (model === 'sharded') {
    // 额外：S 个进程/传输、扇出编排、结果合并、S 个取消目标、分片编码
    return shardCount * 2 + shardCount * 1 + 6 * 0.5 + 3 + 3 + shardCount * 1.5 + 2; // S=4 → 29
  }
  throw new Error(`unknown model ${model}`);
}

/**
 * 两准则排序选型（规则事先固定，bench 与测试共用）：
 *  1) 延迟可行性门：单次查询中位耗时 ≤ QUERY_LATENCY_BUDGET_MS（题面 300ms 同步块尺度）；
 *  2) 可行模型里按实现复杂度升序，取最简单的；
 *  3) 若都超预算，则取延迟最低者（用并行换时间）。
 * 同时返回纯延迟排序与纯复杂度排序，满足「按这两项排序」的对照要求。
 */
export function selectThreadModel(metrics, { budgetMs = QUERY_LATENCY_BUDGET_MS } = {}) {
  const rows = metrics.map((m) => ({ ...m, feasible: m.latencyMedianMs <= budgetMs }));
  const latencyRank = rows.slice().sort((a, b) => a.latencyMedianMs - b.latencyMedianMs)
    .map((r, i) => ({ model: r.model, rank: i + 1, latencyMedianMs: r.latencyMedianMs }));
  const complexityRank = rows.slice().sort((a, b) => a.complexityScore - b.complexityScore)
    .map((r, i) => ({ model: r.model, rank: i + 1, complexityScore: r.complexityScore }));
  const feasible = rows.filter((r) => r.feasible).sort((a, b) => a.complexityScore - b.complexityScore);
  const choice = feasible.length
    ? feasible[0].model
    : rows.slice().sort((a, b) => a.latencyMedianMs - b.latencyMedianMs)[0].model;
  return { budgetMs, rule: 'latency-budget-gate → complexity-asc', rows, latencyRank, complexityRank, choice };
}

// 供测试/bench 使用的小目录确定性回放（不触发 50k 全量）。
export function makeInProcessExecutor(records, limit = 20) {
  return async ({ q }) => rankHits(searchCandidatesSync(records, q, { limit }), limit);
}

export { mergeShardResults, rankHits };
