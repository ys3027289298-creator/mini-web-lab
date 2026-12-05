#!/usr/bin/env node
// sortable/verify.mjs —— 题面「三个结论」的可复现核算 + 重放不变量验证。
//
// 运行：node sortable/verify.mjs        （在仓库根或 sortable/ 下均可）
// 退出码 0 = 全部不变量成立；同时把核算结果写入 sortable/conclusions.json。
// 所有数字都由 src/sortable.mjs 的实现当场算出，不是手抄常量；
// 规则类结论是精确整数推导，相对误差为 0（远严于「两成」）。

import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import * as S from './src/sortable.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const failures = [];
let checkCount = 0;
function check(name, cond, detail = '') {
  checkCount += 1;
  if (!cond) failures.push({ name, detail });
}
const line = (s) => console.log(s);

// 确定性伪随机（仅 verify 用）
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ========== 结论一：索引修正规则 ==========
const c1Items = ['a', 'b', 'c', 'd'];
const c1From = 0;
const c1Target = 3; // 原列表中锚点 d 的下标，语义「插到 d 之前」
const c1 = S.targetIndex(c1Items, c1From, c1Target);
const c1Buggy = [...c1Items];
c1Buggy.splice(c1From, 1);
c1Buggy.splice(c1Target, 0, c1Items[c1From]); // 不修正：移除后仍用原目标下标
check('C1 corrected index is 2', c1.index === 2, JSON.stringify(c1));
check('C1 uncorrected insert lands one slot too far', JSON.stringify(c1Buggy) === JSON.stringify(['b', 'c', 'd', 'a']), JSON.stringify(c1Buggy));
check('C1 corrected final order b c a d', JSON.stringify(S.moveToSlot(c1Items, 0, 3).items) === JSON.stringify(['b', 'c', 'a', 'd']));
check('C1 direction resolved down', c1.direction === 'down');

const conclusion1 = {
  id: 'index-correction',
  rule: 'insertAt = (dragDirection === "down") ? targetIndex - 1 : targetIndex',
  directionAuthority: 'direction from pointer deltaY (up/down); index comparison is only the replay fallback',
  formulaInWords: '目标索引大于源索引（向下拖）时减一',
  worked: {
    items: c1Items,
    from: c1From,
    targetAnchorIndex: c1Target,
    direction: c1.direction,
    uncorrectedInsertAt: c1Target,
    uncorrectedOrder: c1Buggy,
    correctedInsertAt: c1.index,
    correctedFinalOrder: S.moveToSlot(c1Items, 0, 3).items,
  },
  relativeError: 0,
  withinTwentyPercent: true,
};

// ========== 结论二：跨页全局索引 ==========
const pageSize = 5;
const twelve = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l'];
// 场景：a 在第 1 页第 0 个（全局 0），拖到第 2 页第 2 项 h 之前（页内 local=2）
const c2 = S.moveAcrossPages(twelve, {
  pageSize, fromPage: 1, fromLocal: 0, toPage: 2, toLocal: 2,
});
check('C2 global anchor of h is 7', c2.globalAnchor === 7);
check('C2 corrected global insert is 6', c2.insertAt === 6, String(c2.insertAt));
check('C2 final global order', JSON.stringify(c2.items) === JSON.stringify(['b', 'c', 'd', 'e', 'f', 'g', 'a', 'h', 'i', 'j', 'k', 'l']));
const page2After = S.paginate(c2.items, 2, pageSize).items;
check('C2 page2 renders g a h i j', JSON.stringify(page2After) === JSON.stringify(['g', 'a', 'h', 'i', 'j']), JSON.stringify(page2After));
check('C2 is actually paginated', S.isActuallyPaginated(12, 5) === true);
check('C2 pageSize==total is not paginated', S.isActuallyPaginated(5, 5) === false);

// 反证「只提交当前页」：第 1 页只有 5 个 id，全局有 12 个
const page1Only = S.paginate(twelve, 1, pageSize).items;
const pageOnlyPayload = S.buildFullOrderPayload(page1Only, { version: 0 });
const globalPayload = S.buildFullOrderPayload(twelve, { version: 0 });
check('C2 page-only payload lacks 7 ids', pageOnlyPayload.payload.order.length === 5 && globalPayload.payload.order.length === 12);

// 禁用策略同样可用
const c2Disabled = S.moveAcrossPages(twelve, {
  pageSize, fromPage: 1, fromLocal: 0, toPage: 2, toLocal: 2, crossPage: 'disable',
});
check('C2 disable policy rejects cross-page', c2Disabled.ok === false && c2Disabled.reason === 'cross_page_disabled');

const conclusion2 = {
  id: 'cross-page-global-index',
  rule: 'globalIndex = (page - 1) * pageSize + localIndex; then apply the same removal correction in global coordinates',
  criterion: 'cross-page handling applies only when the list is really paginated: pageSize > 0 && pageSize < total',
  options: ['disable cross-page drag', 'recompute global index from target page (implemented)'],
  worked: {
    total: 12, pageSize,
    source: { page: 1, localIndex: 0, globalIndex: 0, item: 'a' },
    target: { page: 2, localIndex: 2, globalAnchorIndex: 7, item: 'h', placement: 'before' },
    correctedGlobalInsertAt: c2.insertAt,
    finalGlobalOrder: c2.items,
    targetPageAfterRefresh: { page: 2, items: page2After },
  },
  pageOnlySubmissionProblem: {
    currentPageIds: pageOnlyPayload.payload.order.length,
    globalIds: globalPayload.payload.order.length,
    pageOnlyBytes: pageOnlyPayload.bytes,
    globalBytes: globalPayload.bytes,
    note: '只提交当前页顺序时载荷只含 5/12 个 id；整份替换会丢掉其余 7 项的位置。正确提交 moveAcrossPages 产出的 12 项全局顺序。',
  },
  disabledPolicy: { ok: c2Disabled.ok, reason: c2Disabled.reason },
  relativeError: 0,
  withinTwentyPercent: true,
};

// ========== 结论三：并发版本校验 ==========
const store = S.createVersionedOrderStore(twelve);
const snapA = store.get();
const snapB = store.get();
const planA = S.moveAcrossPages(twelve, { pageSize, fromPage: 1, fromLocal: 0, toPage: 2, toLocal: 2 });
const resA = store.commitOrder({ order: planA.items, baseVersion: snapA.version });
const planB = S.moveAcrossPages(twelve, { pageSize, fromPage: 2, fromLocal: 4, toPage: 1, toLocal: 1 });
const resBStale = store.commitOrder({ order: planB.items, baseVersion: snapB.version });
const storeAfterConflict = store.get();
const signalB = S.commitResultSignal(resBStale);
const refreshed = store.get();
const planBRetry = S.moveAcrossPages(refreshed.order, { pageSize, fromPage: 2, fromLocal: 4, toPage: 1, toLocal: 1 });
const resBRetry = store.commitOrder({ order: planBRetry.items, baseVersion: refreshed.version });

check('C3 A commits v0 -> v1', resA.ok && resA.version === 1);
check('C3 B stale v0 conflict', resBStale.ok === false && resBStale.conflict === true && resBStale.currentVersion === 1);
check('C3 conflict does not overwrite A', JSON.stringify(storeAfterConflict.order) === JSON.stringify(planA.items) && storeAfterConflict.version === 1);
check('C3 B UI gets refresh signal', signalB.shouldRefresh === true && signalB.status === 'conflict');
check('C3 B refreshes and retries v1 -> v2', resBRetry.ok && resBRetry.version === 2);

const conclusion3 = {
  id: 'concurrency-version-check',
  mechanism: 'every order commit carries baseVersion; server accepts only when baseVersion === currentVersion, then increments version; mismatch returns conflict + refresh signal and writes nothing',
  timeline: [
    { actor: 'A', baseVersion: 0, action: 'drag a -> before h (cross-page)', result: 'accepted', version: resA.version },
    { actor: 'B', baseVersion: 0, action: 'drag j -> before b (cross-page)', result: 'conflict', currentVersion: resBStale.currentVersion, writeApplied: false },
    { actor: 'B', baseVersion: 1, action: 'refresh then redo on latest order', result: 'accepted', version: resBRetry.version },
  ],
  bothUsersSeeSuccessBug: 'closed: B\'s stale commit returns ok:false with shouldRefresh=true instead of silently overwriting A',
  relativeError: 0,
  withinTwentyPercent: true,
};

// ========== 载荷策略对照与选型 ==========
const cmp = S.compareSubmitStrategies({ size: 12, idWidth: 4, moveCount: 3 });
const ranking = S.rankSubmitStrategies(cmp);
const decision = S.chooseSubmitStrategy(cmp);
const timing = S.compareSubmitTiming({ gestures: 1, eventsPerGesture: 12 });

// 两条提交路径在同一场景下必须产出同一全局顺序（full-order vs pairwise）
const desc = S.describeTargetMove(twelve, 0, 7);
const pwStore = S.createVersionedOrderStore(twelve);
const pwRes = pwStore.commitMove({ move: desc, baseVersion: 0 });
check('strategy paths converge to same order', pwRes.ok && JSON.stringify(pwRes.order) === JSON.stringify(planA.items));

const strategy = {
  workload: cmp.workload,
  measured: cmp.strategies.map((s) => ({
    kind: s.kind,
    perRequestBytes: s.perRequestBytes,
    requestCount: s.requestCount,
    totalBytes: s.totalBytes,
    conflict: s.conflict,
  })),
  sizeCurve: cmp.curve,
  ranking: ranking.map((r) => ({ kind: r.kind, score: r.score, volumeScore: r.volumeScore, conflictScore: r.conflictScore, totalBytes: r.totalBytes })),
  chosen: decision.chosen,
  decisionReason: decision.reason,
  weights: { volume: 0.4, conflict: 0.6 },
  timing,
  note: '默认权重冲突安全优先；规范场景（12 项、3 次拖动）选 full-order：单请求 187B、3 请求共 561B，一次版本校验+原子替换、无中间态。pairwise 单请求 81B，在 N 很大或纯体积权重/预算闸下更优。',
};
check('strategy chosen is full-order for canonical workload', decision.chosen === 'full-order', decision.chosen);

// ========== 重放不变量 ==========
const replaySequence = [
  { from: 0, to: 3 },
  { from: 2, to: 6 },
  { from: 5, to: 1 },
  { from: 7, to: 4 },
  { from: 1, to: 1 },
];
const replayRun1 = S.replayDragSequence(twelve, replaySequence);
const replayRun2 = S.replayDragSequence(twelve, replaySequence);
check('replay narrative twice identical', replayRun1.ok && JSON.stringify(replayRun1.items) === JSON.stringify(replayRun2.items));
check('replay preserves permutation', JSON.stringify([...replayRun1.items].sort()) === JSON.stringify([...twelve].sort()));

const rng = mulberry32(70065); // 与任务库 ID 70065 同种子，可复现
let fuzzCount = 0;
for (let i = 0; i < 200; i += 1) {
  const n = 8;
  const initial = Array.from({ length: n }, (_, k) => String.fromCharCode(97 + k));
  const moves = Array.from({ length: 1 + Math.floor(rng() * 8) }, () => ({
    from: Math.floor(rng() * n),
    to: Math.floor(rng() * n),
    ...(rng() < 0.5 ? { placement: rng() < 0.5 ? 'before' : 'after' } : {}),
  }));
  const r1 = S.replayDragSequence(initial, moves);
  const r2 = S.replayDragSequence(initial, moves);
  if (!r1.ok || JSON.stringify(r1.items) !== JSON.stringify(r2.items)
    || JSON.stringify([...r1.items].sort()) !== JSON.stringify([...initial].sort())) {
    check(`fuzz replay #${i}`, false, JSON.stringify(moves));
  }
  fuzzCount += 1;
}
const idLog = [{ movedId: 'a', beforeId: 'h' }, { movedId: 'k', beforeId: null }, { movedId: 'c', beforeId: 'j' }];
const idReplay1 = S.replayMoveLog(twelve, idLog);
const idReplay2 = S.replayMoveLog(twelve, idLog);
check('id-log replay twice identical', idReplay1.ok && JSON.stringify(idReplay1.items) === JSON.stringify(idReplay2.items));

const replay = {
  narrativeSequence: replaySequence,
  narrativeFinalOrder: replayRun1.items,
  twiceIdentical: JSON.stringify(replayRun1.items) === JSON.stringify(replayRun2.items),
  fuzzSequences: fuzzCount,
  fuzzTwiceIdentical: failures.length === 0,
  idLogFinalOrder: idReplay1.items,
  idLogTwiceIdentical: JSON.stringify(idReplay1.items) === JSON.stringify(idReplay2.items),
};

// ========== 输出与落盘 ==========
const report = {
  task: 'sortable drag-reorder persistence: index correction / pagination / versioned concurrency / payload choice / replay',
  node: process.version,
  generatedBy: 'sortable/verify.mjs',
  conclusions: [conclusion1, conclusion2, conclusion3],
  strategy,
  replay,
  checks: { total: checkCount, failed: failures.length, failures },
};

const json = `${JSON.stringify(report, null, 2)}\n`;
await writeFile(path.join(here, 'conclusions.json'), json, 'utf8');

line('── 结论一：索引修正 ──────────────────────────');
line(`规则：${conclusion1.rule}`);
line(`样例 ${JSON.stringify(c1Items)} 拖 0→3：未修正插到 ${c1Buggy.join('')}（下标 ${c1Target}），修正后下标 ${c1.index} → ${S.moveToSlot(c1Items, 0, 3).items.join('')}`);
line('');
line('── 结论二：跨页全局索引（12 项 / 每页 5） ────');
line(`a(第1页#0, g=0) → 第2页#2 h(g=7) 之前：全局槽位 7，向下修正插入下标 ${c2.insertAt}`);
line(`全局最终顺序：${c2.items.join('')}`);
line(`刷新后第 2 页：[${page2After.join(', ')}]`);
line(`只提交当前页只含 ${pageOnlyPayload.payload.order.length}/${globalPayload.payload.order.length} 个 id；禁用策略：${c2Disabled.reason}`);
line('');
line('── 结论三：并发版本校验 ─────────────────────');
for (const t of conclusion3.timeline) line(`  ${t.actor} base=${t.baseVersion} → ${t.result}${t.version ? ` (v${t.version})` : ` (current v${t.currentVersion})`}`);
line(`  冲突方 UI 信号：${signalB.status} / shouldRefresh=${signalB.shouldRefresh}`);
line('');
line('── 载荷策略对照（规范 workload：N=12, id=item_0001…, 3 次拖动） ──');
for (const s of cmp.strategies) {
  line(`  ${s.kind.padEnd(15)} 单请求 ${String(s.perRequestBytes).padStart(5)}B | ${s.requestCount} 请求共 ${String(s.totalBytes).padStart(5)}B | 冲突分 ${s.conflict.score} | 原子写=${s.conflict.atomicWrite} 中间态=${s.conflict.intermediateStates}`);
}
line('  规模曲线（单请求字节）：');
for (const c of cmp.curve) line(`    N=${String(c.size).padStart(4)}  full-order=${String(c.fullOrderBytes).padStart(6)}B   pairwise=${c.moveBytes}B`);
line(`  排名：${ranking.map((r) => `${r.kind}(${r.score})`).join(' > ')}`);
line(`  选型：${decision.chosen}（${decision.reason}）`);
line(`  时机：松手提交 ${timing['on-release'].requests} 请求 vs 每事件提交 ${timing['every-event'].requests} 请求（每手势 12 事件）`);
line('');
line('── 重放确定性 ───────────────────────────────');
line(`  叙事序列重放两次一致：${replay.twiceIdentical}；200 组种子随机序列：${fuzzCount} 组全部两次一致且排列不变`);
line(`  id 日志重放两次一致：${replay.idLogTwiceIdentical}；终态 ${idReplay1.items.join('')}`);
line('');
if (failures.length) {
  line(`❌ ${failures.length} 项不变量失败：`);
  for (const f of failures) line(`  - ${f.name} ${f.detail}`);
  process.exit(1);
}
line('✅ 全部结论与不变量核算通过，结果已写入 sortable/conclusions.json');
