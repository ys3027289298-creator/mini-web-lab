// worker 主题本题的可执行规格：传输决策 / 防抖标定 / 序号丢弃 / 协作取消 /
// 真实 Worker 端到端 / 控制器接线 / DOM 主线程边界 / 双跑确定性 / 模型选型规则。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  fuzzyMatchDP,
  scoreCandidate,
  searchCandidatesSync,
  rankHits,
  mergeShardResults,
  resultSignature,
  fnv1aHex,
} from '../src/fuzzy.mjs';
import {
  buildCatalog,
  encodeCatalogBuffer,
  decodeCatalogBuffer,
  encodeShards,
  transferPlan,
  mulberry32,
  STRIDE,
  RECORD_COUNT,
  TRANSFER_THRESHOLD_BYTES,
} from '../src/catalog.mjs';
import {
  meanGap,
  debounceWindowFromTyping,
  createVirtualTimers,
  createSearchSession,
  DEBOUNCE_FACTOR,
} from '../src/search-session.mjs';
import { scanIndexAsync, createSearchWorker, ABORT_CHUNK_RECORDS } from '../src/search-worker-core.mjs';
import { createWorkerClient, createInMemoryTransport, createNodeWorkerTransport } from '../src/worker-client.mjs';
import { createSearchController } from '../src/search-controller.mjs';
import { renderResultsToContainer } from '../src/dom-render.mjs';
import {
  CANONICAL_KEYS,
  CANONICAL_GAPS_MS,
  CANONICAL_AT_MS,
  CANONICAL_QUERY,
  CANONICAL_MEAN_GAP_MS,
  CANONICAL_DEBOUNCE_MS,
  transferConclusion,
  debounceConclusion,
  cancelConclusion,
  replayCanonicalVirtual,
  replayTwiceAreDeterministic,
  selectThreadModel,
  complexityScore,
  canonicalCatalog,
  canonicalOracle,
  QUERY_LATENCY_BUDGET_MS,
} from '../src/scenario.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const src = (f) => readFile(join(here, '..', 'src', f), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 小目录（确定性种子的前 n 条），用于快速的真实 Worker / 控制器测试。
function smallCatalog(n = 200) {
  return buildCatalog({ count: n });
}

// 内存假传输：post 记录发出的消息，deliver 模拟 Worker 回包。
function fakeTransport(autoReady = true) {
  let handler = null;
  const sent = [];
  const transport = {
    sent,
    post(message) {
      sent.push(message);
      if (autoReady && message.type === 'init') {
        setImmediate(() => handler?.({ type: 'ready', count: message.count, bytes: message.buffer?.byteLength ?? 0 }));
      }
    },
    onMessage(h) {
      handler = h;
    },
    deliver(message) {
      handler?.(message);
    },
    terminate() {},
  };
  return transport;
}

// ---------------------------------------------------------------------------
// 模糊匹配内核
// ---------------------------------------------------------------------------

test('fuzzy DP：精确前缀命中优于分散子序列', () => {
  const prefix = fuzzyMatchDP('ab', 'abacus');
  const scattered = fuzzyMatchDP('ab', 'aXbXb');
  assert.equal(prefix.ok, true);
  assert.equal(scattered.ok, true);
  assert.ok(prefix.score > scattered.score);
});

test('fuzzy DP：中文子序列命中', () => {
  assert.equal(fuzzyMatchDP('机械', '青禾机械键盘 209 型').ok, true);
  assert.equal(fuzzyMatchDP('键盘', '青禾机械键盘 209 型').ok, true);
  assert.equal(fuzzyMatchDP('手机', '青禾机械键盘 209 型').ok, false);
});

test('fuzzy DP：空查询放行，超长查询不可达', () => {
  assert.deepEqual(fuzzyMatchDP('', 'abc'), { ok: true, score: 0, positions: [] });
  assert.equal(fuzzyMatchDP('abcdef', 'ab').ok, false);
});

test('fuzzy DP：相邻连续匹配得分高于等距分散匹配（同长度、同无边界条件）', () => {
  const adjacent = fuzzyMatchDP('kb', 'kbxxxx'); // k@0、b@1 相邻，均非词首分隔后
  const scattered = fuzzyMatchDP('kb', 'kxxxxb'); // b 在末尾、前一字符是 x，不相邻
  assert.equal(adjacent.ok, true);
  assert.equal(scattered.ok, true);
  assert.ok(adjacent.score > scattered.score);
  // 词首/分隔后命中有独立奖励：'k-x-b' 里的 b 是分隔后词首，应高于无边界的分散
  const boundaryHit = fuzzyMatchDP('kb', 'k-x-b');
  assert.ok(boundaryHit.score > scattered.score);
});

test('排序全序：分数降序、同分按 id 升序，两次结果一致', () => {
  const records = [
    { id: 3, title: '机械键盘', category: '数码', tags: [], alias: 'mechanical-keyboard' },
    { id: 1, title: '机械键盘', category: '数码', tags: [], alias: 'mechanical-keyboard' },
    { id: 2, title: '机械键盘', category: '数码', tags: [], alias: 'mechanical-keyboard' },
  ];
  const r1 = searchCandidatesSync(records, '机械', { limit: 10 });
  const r2 = searchCandidatesSync(records, '机械', { limit: 10 });
  assert.deepEqual(r1.map((x) => x.id), [1, 2, 3]);
  assert.deepEqual(r1, r2);
});

test('rankHits 不改变分数但确定性截断', () => {
  const hits = [
    { id: 2, score: 1 }, { id: 1, score: 3 }, { id: 3, score: 3 }, { id: 4, score: 0 },
  ];
  assert.deepEqual(rankHits(hits, 2).map((h) => h.id), [1, 3]);
});

test('mergeShardResults：分片并集全局重排，top-K 与单跑一致', () => {
  const cat = smallCatalog(120);
  const shards = encodeShards(cat, 4);
  const parts = shards.map((s) => {
    const recs = decodeCatalogBuffer(s.buffer, { count: s.count });
    return searchCandidatesSync(recs, 'mechanical', { limit: 20 });
  });
  const merged = mergeShardResults(parts, 20);
  const oracle = searchCandidatesSync(cat, 'mechanical', { limit: 20 });
  assert.deepEqual(merged.map((r) => r.id), oracle.map((r) => r.id));
});

test('结果签名稳定且随内容变化', () => {
  const a = [{ id: 1, score: 10, title: '甲' }];
  const b = [{ id: 1, score: 10, title: '甲' }];
  const c = [{ id: 2, score: 10, title: '甲' }];
  assert.equal(resultSignature(a), resultSignature(b));
  assert.notEqual(resultSignature(a), resultSignature(c));
  assert.match(fnv1aHex('x'), /^[0-9a-f]{8}$/);
});

test('scoreCandidate 多 token 必须全部命中', () => {
  const r = { title: '无线机械键盘', category: '数码', tags: ['蓝牙'], alias: 'wireless-mechanical-keyboard' };
  assert.equal(scoreCandidate(r, '无线 键盘').ok, true);
  assert.equal(scoreCandidate(r, '无线 相机').ok, false);
});

// ---------------------------------------------------------------------------
// 目录与传输决策
// ---------------------------------------------------------------------------

test('canonical 目录：50000 条、字段完整、两次生成逐字节同构', () => {
  const cat = canonicalCatalog();
  assert.equal(cat.length, RECORD_COUNT);
  assert.equal(RECORD_COUNT, 50_000);
  for (const r of cat.slice(0, 500)) {
    assert.ok(Number.isInteger(r.id));
    assert.ok(typeof r.title === 'string' && r.title.length > 0);
    assert.ok(typeof r.category === 'string');
    assert.ok(Array.isArray(r.tags) && r.tags.length >= 1);
    assert.ok(typeof r.alias === 'string');
  }
  const again = buildCatalog();
  assert.deepEqual(again, cat);
  // PRNG 确定性 sanity
  const r1 = mulberry32(42); const r2 = mulberry32(42);
  assert.deepEqual([r1(), r1(), r1()], [r2(), r2(), r2()]);
});

test('定长打包：字节数 = 128 × 条数，解码往返一致', () => {
  const cat = smallCatalog(37);
  const buf = encodeCatalogBuffer(cat);
  assert.equal(buf.byteLength, 37 * STRIDE);
  const dec = decodeCatalogBuffer(buf, { count: 37 });
  assert.deepEqual(dec, cat);
});

test('transferPlan：公式值与阈值决策（含边界等号）', () => {
  const plan = transferPlan();
  assert.equal(plan.bytesPerRecord, 128);
  assert.equal(plan.payloadBytes, 6_400_000);
  assert.equal(plan.payloadMiB, 6.103515625);
  assert.equal(plan.thresholdBytes, TRANSFER_THRESHOLD_BYTES);
  assert.equal(plan.mode, 'transfer'); // 6.1MiB ≥ 1MiB
  assert.equal(transferPlan({ count: 100, bytesPerRecord: 128 }).mode, 'clone'); // 12.8KB < 1MiB
  assert.equal(transferPlan({ count: 1000 * 1024, bytesPerRecord: 1024 }).mode, 'transfer'); // 恰好 1MiB
});

test('encodeShards：分片不重不漏覆盖全部记录', () => {
  const cat = smallCatalog(203);
  const shards = encodeShards(cat, 4);
  assert.equal(shards.length, 4);
  assert.equal(shards.reduce((a, s) => a + s.count, 0), 203);
  const ids = [];
  for (const s of shards) {
    assert.equal(s.buffer.byteLength, s.count * STRIDE);
    const recs = decodeCatalogBuffer(s.buffer, { count: s.count });
    for (const r of recs) ids.push(r.id);
  }
  ids.sort((a, b) => a - b);
  assert.deepEqual(ids, cat.map((r) => r.id));
});

test('打包对超长字符串截断而不越界', () => {
  const weird = [{ id: 0, title: '字'.repeat(100), category: '分类'.repeat(20), tags: ['标签'.repeat(20)], alias: 'a'.repeat(60) }];
  const buf = encodeCatalogBuffer(weird);
  const dec = decodeCatalogBuffer(buf, { count: 1 });
  assert.ok(dec[0].title.length <= 64);
  assert.ok(buf.byteLength === STRIDE);
});

// ---------------------------------------------------------------------------
// 防抖标定与会话状态机
// ---------------------------------------------------------------------------

test('防抖窗口：canonical 间隔均值 140 → 210，夹取边界生效', () => {
  assert.equal(CANONICAL_GAPS_MS.reduce((a, b) => a + b, 0), 1260);
  assert.equal(CANONICAL_MEAN_GAP_MS, 140);
  assert.equal(CANONICAL_DEBOUNCE_MS, 210);
  assert.equal(debounceWindowFromTyping(CANONICAL_GAPS_MS), 210);
  assert.equal(debounceWindowFromTyping([10, 10]), 120); // 夹到 min
  assert.equal(debounceWindowFromTyping([5000, 5000]), 300); // 夹到 max
  assert.equal(debounceWindowFromTyping([]), 120);
});

test('canonical 轨迹的绝对时刻正确且查询串为 mechanical', () => {
  assert.deepEqual(CANONICAL_AT_MS, [0, 120, 270, 380, 540, 670, 840, 960, 1100, 1260]);
  assert.equal(CANONICAL_KEYS.join(''), CANONICAL_QUERY);
});

test('虚拟时钟回放：序列内不触发，安静窗口后恰好一次运行且签名=oracle', async () => {
  const out = await replayCanonicalVirtual();
  assert.equal(out.coalescedRuns, 1);
  assert.equal(out.rendered.length, 1);
  assert.equal(out.rendered[0].q, 'mechanical');
  assert.equal(out.finalSignature, resultSignature(canonicalOracle('mechanical')));
  assert.equal(out.drops.length, 0);
});

test('同一串按键重放两次：最终签名完全相同', async () => {
  const d = await replayTwiceAreDeterministic();
  assert.equal(d.identical, true);
  assert.equal(d.signature, 'fnv1a-156cdf99'); // 评分内核与 canonical 目录的确定性指纹（改动评分需同步更新）
  assert.equal(d.passSignatures[0], d.passSignatures[1]);
});

test('防抖：每次按键重置窗口，停顿超过窗口才触发', async () => {
  const timers = createVirtualTimers(0);
  let runs = 0;
  const session = createSearchSession({
    waitMs: 100,
    now: timers.now,
    setTimeout: (fn, ms) => timers.setTimeout(fn, ms),
    clearTimeout: (id) => timers.clearTimeout(id),
    execute: async () => { runs++; return []; },
  });
  session.input('a', 0);
  await timers.advance(60); // 未到 100
  session.input('ab', 60); // 重置
  await timers.advance(60); // 距上次 60，仍未到
  assert.equal(runs, 0);
  await timers.advance(100); // 距上次 160 > 100 → 触发一次
  await Promise.resolve(); await Promise.resolve();
  assert.equal(runs, 1);
  session.destroy();
});

test('序号权威：乱序返回时旧代结果被丢弃，渲染只收最新代', async () => {
  const deferred = new Map();
  const renders = [];
  const drops = [];
  const cancels = [];
  const session = createSearchSession({
    waitMs: 999,
    setTimeout: () => 1,
    clearTimeout: () => {},
    execute: ({ seq }) => new Promise((resolve) => deferred.set(seq, resolve)),
    render: ({ seq, results }) => renders.push({ seq, results }),
    onDrop: (info) => drops.push(info),
    onCancelGeneration: (prev, next) => cancels.push({ prev, next }),
  });

  session.input('a');
  const p1 = session.flush(); // seq=1，挂起
  session.input('ab');
  const p2 = session.flush(); // seq=2，取消上一代
  assert.deepEqual(cancels, [{ prev: 1, next: 2 }]);

  deferred.get(2)(['B']); // 新结果先回
  await p2;
  assert.deepEqual(renders, [{ seq: 2, results: ['B'] }]);

  deferred.get(1)(['A']); // 旧结果后回（乱序）
  await p1;
  assert.equal(renders.length, 1);
  assert.equal(drops.length, 1);
  assert.equal(drops[0].seq, 1);
  assert.equal(drops[0].currentSeq, 2);
  session.destroy();
});

// ---------------------------------------------------------------------------
// Worker 内核：分块取消与消息协议（内存传输）
// ---------------------------------------------------------------------------

test('scanIndexAsync：块边界协作取消，停止位置在块粒度上', async () => {
  const records = smallCatalog(50);
  const index = { records };
  let cancelAtYield = false;
  const out = await scanIndexAsync(index, '机械', {
    chunkSize: 4,
    shouldCancel: () => cancelAtYield,
    yieldFn: async () => { cancelAtYield = true; }, // 模拟 cancel 消息在让出期间到达
  });
  assert.equal(out.cancelled, true);
  assert.ok(out.scanned <= 8); // 第一个块后检查未取消→让出时置位→第二个块后停止
});

test('createSearchWorker：init/query/result 协议在内存传输上闭环', async () => {
  const transport = createInMemoryTransport();
  const worker = createSearchWorker(transport);
  const cat = smallCatalog(30);
  const buffer = encodeCatalogBuffer(cat);
  transport.deliver({ type: 'init', stride: STRIDE, count: 30, buffer });
  assert.ok(transport.sent.some((m) => m.type === 'ready' && m.count === 30));

  transport.deliver({ type: 'query', seq: 7, q: '机械', limit: 20 });
  // scanIndexAsync 每块让出一次 setImmediate；30 条一块，等若干 tick。
  await sleep(30);
  const result = transport.sent.find((m) => m.type === 'result' && m.seq === 7);
  assert.ok(result, '应收到 seq=7 的 result');
  const oracle = searchCandidatesSync(cat, '机械', { limit: 20 });
  assert.deepEqual(result.results.map((r) => r.id), oracle.map((r) => r.id));

  // cancel 一个不存在/已完成的 seq 不报错
  transport.deliver({ type: 'cancel', seq: 999 });
  assert.ok(worker);
});

test('Worker 侧源码不引用 DOM（渲染边界的静态护栏）', async () => {
  const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const core = stripComments(await src('search-worker-core.mjs'));
  const entry = stripComments(await src('search.worker.mjs'));
  assert.ok(!/\bdocument\b/.test(core), 'worker-core 代码不得访问 document');
  assert.ok(!/\bdocument\b/.test(entry), 'worker 入口代码不得访问 document');
  assert.ok(!/window\./.test(core + entry), 'worker 不得访问 window');
  assert.ok(!core.includes('dom-render'), 'worker 不得引入 DOM 渲染模块');
});

// ---------------------------------------------------------------------------
// 主线程客户端 + 控制器：假传输做确定性接线测试
// ---------------------------------------------------------------------------

test('createWorkerClient：按 seq 路由回包，ready 握手', async () => {
  const transport = fakeTransport(true);
  const client = createWorkerClient(transport);
  const cat = smallCatalog(10);
  await client.init({ buffer: encodeCatalogBuffer(cat), stride: STRIDE, count: 10 });
  assert.equal(client.stats.messagesIn >= 1, true);

  const p = client.query({ seq: 5, q: 'x', limit: 5 });
  const queryMsg = transport.sent.find((m) => m.type === 'query' && m.seq === 5);
  assert.ok(queryMsg);
  transport.deliver({ type: 'result', seq: 5, results: [{ id: 1 }], ms: 1, scanned: 10 });
  const out = await p;
  assert.deepEqual(out.results, [{ id: 1 }]);
  await client.terminate();
});

test('控制器（假传输）：新一代取消旧 seq，乱序回包只渲染最新', async () => {
  const transport = fakeTransport(true);
  const renders = [];
  const controller = await createSearchController({
    mode: 'serial',
    catalog: { buffer: new ArrayBuffer(STRIDE * 10), stride: STRIDE, count: 10 },
    createTransport: async () => transport,
    timers: { setTimeout: () => 0, clearTimeout: () => {} },
    render: (results, meta) => renders.push({ seq: meta.seq, ids: results.map((r) => r.id) }),
  });

  controller.input('a');
  const p1 = controller.flush(); // seq1 → query 已发出
  assert.ok(transport.sent.some((m) => m.type === 'query' && m.seq === 1));

  controller.input('ab');
  const p2 = controller.flush(); // seq2 → 应先发 cancel(1) 再发 query(2)
  const cancelIdx = transport.sent.findIndex((m) => m.type === 'cancel' && m.seq === 1);
  const query2Idx = transport.sent.findIndex((m) => m.type === 'query' && m.seq === 2);
  assert.ok(cancelIdx >= 0 && query2Idx > cancelIdx, '取消消息必须先于新一代查询');

  transport.deliver({ type: 'result', seq: 2, results: [{ id: 20 }, { id: 21 }] });
  await p2;
  assert.deepEqual(renders, [{ seq: 2, ids: [20, 21] }]);

  transport.deliver({ type: 'result', seq: 1, results: [{ id: 10 }] });
  await p1;
  assert.equal(renders.length, 1, '旧代结果不得渲染');
  assert.equal(controller.stats.dropped, 1);
  assert.equal(controller.stats.cancelGenerations, 1);
  await controller.destroy();
});

test('DOM 渲染 sink：主线程把结果挂进容器；无 document 时抛错（Worker 反例）', () => {
  const liNodes = [];
  const fakeDoc = {
    createElement(tag) {
      const node = {
        tag, className: '', dataset: {}, textContent: '', children: [],
        append(...kids) { this.children.push(...kids); },
      };
      liNodes.push(node);
      return node;
    },
  };
  const container = { children: [], replaceChildren() { this.children = []; }, append(el) { this.children.push(el); } };
  const results = [
    { id: 1, title: '青禾机械键盘 209 型', category: '数码', tags: ['蓝牙'] },
    { id: 2, title: '墨白无线鼠标 536 型', category: '数码', tags: ['热销'] },
  ];
  const list = renderResultsToContainer(container, results, { query: '机械', doc: fakeDoc });
  assert.equal(list.tag, 'ul');
  assert.equal(container.children.length, 1);
  assert.equal(list.children.length, 2);
  assert.equal(list.children[0].children.find((n) => n.className === 'search-result-title').textContent, '青禾机械键盘 209 型');
  assert.throws(() => renderResultsToContainer(null, results), /主线程/);
});

// ---------------------------------------------------------------------------
// 真实 node:worker_threads 端到端
// ---------------------------------------------------------------------------

test('真实 Worker：6.4MB 目录转移后父缓冲 detach，查询结果与 oracle 一致', async () => {
  const cat = canonicalCatalog();
  const buffer = encodeCatalogBuffer(cat);
  const transport = await createNodeWorkerTransport();
  const client = createWorkerClient(transport);
  await client.init({ buffer, stride: STRIDE, count: RECORD_COUNT });
  assert.equal(buffer.byteLength, 0, 'Transferable 转移后主线程缓冲必须被 detach');

  const out = await client.query({ seq: 1, q: 'mechanical', limit: 20 });
  const oracle = canonicalOracle('mechanical', 20);
  assert.deepEqual(out.results.map((r) => r.id), oracle.map((r) => r.id));
  assert.ok(out.ms > 0);
  await client.terminate();
});

test('真实控制器（小目录 + 真实定时器）：输入→防抖→Worker→主线程渲染', async () => {
  const cat = smallCatalog(200);
  const buffer = encodeCatalogBuffer(cat);
  const renders = [];
  const controller = await createSearchController({
    mode: 'serial',
    catalog: { buffer, stride: STRIDE, count: cat.length },
    debounceMs: 25,
    render: (results, meta) => renders.push({ seq: meta.seq, q: meta.q, sig: resultSignature(results), ids: results.map((r) => r.id) }),
  });
  controller.input('mechanical');
  await sleep(200);
  assert.equal(renders.length, 1);
  const oracle = searchCandidatesSync(cat, 'mechanical', { limit: 20 });
  assert.deepEqual(renders[0].ids, oracle.map((r) => r.id));
  assert.equal(renders[0].sig, resultSignature(oracle));
  await controller.destroy();
});

test('真实控制器双跑同一按键串：两次最终签名相同（串行 + 分片各验一次）', async () => {
  const cat = smallCatalog(200);
  const oracle = searchCandidatesSync(cat, 'mechanical', { limit: 20 });
  const expectedSig = resultSignature(oracle);

  async function driveSerialTwice() {
    const buffer = encodeCatalogBuffer(cat);
    const sigs = [];
    const controller = await createSearchController({
      mode: 'serial',
      catalog: { buffer, stride: STRIDE, count: cat.length },
      debounceMs: 25,
      render: (results) => sigs.push(resultSignature(results)),
    });
    for (let pass = 0; pass < 2; pass++) {
      let q = '';
      for (const ch of CANONICAL_KEYS) {
        q += ch;
        controller.input(q);
        await sleep(6); // 间隔 6ms < 防抖 25ms，整串合并为一次查询
      }
      await sleep(160);
      assert.equal(sigs.at(-1), expectedSig, `serial pass ${pass + 1} 签名应等于 oracle`);
    }
    await controller.destroy();
  }
  await driveSerialTwice();

  // 分片控制器：4 个真实 Worker 各持一片，合并结果必须与单跑 oracle 同序
  const shards = encodeShards(cat, 4);
  const shardSigs = [];
  const shardController = await createSearchController({
    mode: 'sharded',
    shards,
    debounceMs: 25,
    render: (results) => shardSigs.push(resultSignature(results)),
  });
  let q = '';
  for (const ch of CANONICAL_KEYS) {
    q += ch;
    shardController.input(q);
    await sleep(6);
  }
  await sleep(200);
  assert.equal(shardSigs.at(-1), expectedSig, '分片合并结果必须与串行 oracle 同签名');
  await shardController.destroy();
});

test('真实 Worker 取消：全量目录上 cancel 在块粒度内中止扫描', async () => {
  const cat = canonicalCatalog();
  const buffer = encodeCatalogBuffer(cat);
  const transport = await createNodeWorkerTransport();
  const client = createWorkerClient(transport);
  await client.init({ buffer, stride: STRIDE, count: RECORD_COUNT });
  const t0 = performance.now();
  const p = client.query({ seq: 99, q: 'mechanical', limit: 20 });
  client.cancel(99);
  const out = await p;
  const elapsed = performance.now() - t0;
  assert.equal(out.cancelled, true);
  assert.ok(out.scanned <= ABORT_CHUNK_RECORDS * 2, `应在两个块内停止，实际 scanned=${out.scanned}`);
  assert.ok(elapsed < 200, `取消应远快于完整扫描，实际 ${elapsed.toFixed(0)}ms`);
  await client.terminate();
});

// ---------------------------------------------------------------------------
// 三个结论与选型规则（钉死公式导出值与 ±20% 容差带）
// ---------------------------------------------------------------------------

test('结论 1：传递方式三要素与容差带', () => {
  const c = transferConclusion();
  assert.equal(c.plan.mode, 'transfer');
  assert.equal(c.referencePayloadBytes, 6_400_000);
  const band = c.toleranceBand;
  assert.ok(TRANSFER_THRESHOLD_BYTES >= band[0] && TRANSFER_THRESHOLD_BYTES <= band[1]);
  assert.equal(c.withinTolerance, true);
});

test('结论 2：防抖 210ms 落在 ±20% 带 [168,252]', () => {
  const c = debounceConclusion();
  assert.equal(c.value, 210);
  assert.deepEqual(c.toleranceBand, [168, 252]);
  assert.ok(c.value >= c.toleranceBand[0] && c.value <= c.toleranceBand[1]);
});

test('结论 3：取消规则含序号权威与块粒度参数', () => {
  const c = cancelConclusion({ medianMs: 20 });
  assert.match(c.value, /seq-latest-only/);
  assert.equal(c.chunkRecords, 2000);
  assert.equal(c.chunkFraction, 0.04);
  assert.ok(c.rule.includes('seq < currentSeq'));
  assert.equal(c.abortLatencyMedianMs, 20);
});

test('选型规则：预算门内取复杂度最低；超预算取延迟最低', () => {
  const metrics = [
    { model: 'serial', latencyMedianMs: 180, complexityScore: complexityScore('serial') },
    { model: 'sharded', latencyMedianMs: 54, complexityScore: complexityScore('sharded') },
  ];
  const d = selectThreadModel(metrics, { budgetMs: QUERY_LATENCY_BUDGET_MS });
  assert.equal(d.choice, 'serial');
  assert.deepEqual(d.latencyRank.map((r) => r.model), ['sharded', 'serial']);
  assert.deepEqual(d.complexityRank.map((r) => r.model), ['serial', 'sharded']);

  const slow = [
    { model: 'serial', latencyMedianMs: 420, complexityScore: 7.5 },
    { model: 'sharded', latencyMedianMs: 120, complexityScore: 29 },
  ];
  const d2 = selectThreadModel(slow, { budgetMs: 300 });
  assert.equal(d2.choice, 'sharded', '单 Worker 超预算时应选分片并行');
});

test('复杂度打分：分片严格高于串行', () => {
  assert.ok(complexityScore('serial') < complexityScore('sharded'));
  assert.equal(complexityScore('sharded', 4), 29);
  assert.equal(complexityScore('serial'), 7.5);
});
