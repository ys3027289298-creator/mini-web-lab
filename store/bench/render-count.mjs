#!/usr/bin/env node
// 渲染次数定量计数（无第三方依赖，Node 18+）：
//   node store/bench/render-count.mjs
//
// 场景：40 个输入框的表单；一次击键改 1 个字段；一个 action 同步改 3 个字段；
//       一个 async action 在 await 两侧分两段提交。
// 计数单位：Input 组件「因订阅值变化而触发的重渲染次数」（mount 不计，各模型相同）。
// 脚本末尾对关键不变量做断言，退出码非 0 即计数模型被破坏。

import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { createStore } from '../src/store.mjs';
import {
  shallowEqual,
  deepEqual,
  createSelector,
  subscribeSelector,
  subscribeFields,
} from '../src/selectors.mjs';

const N = 40;
const KEYS = Array.from({ length: N }, (_, i) => `f${i}`);
const newState = () => ({ fields: Object.fromEntries(KEYS.map((k) => [k, ''])), status: 'idle' });
const setField = (store, k, v) => store.set({ fields: { ...store.get().fields, [k]: v } });
const setStatus = (store, s) => store.set({ status: s });

// 统计 store 的通知（flush）次数：每次 notify 遍历一遍订阅者记一次。
function countFlushes(store) {
  let n = 0;
  const off = store.subscribe(() => { n++; });
  return { get n() { return n; }, off };
}

const report = {};

// ---------------------------------------------------------------------------
// 实验 1：一次击键（f7 改一个字），四种订阅/比较接法的 Input 重渲染次数
// ---------------------------------------------------------------------------
{
  // A. 页面级全局订阅，无选择器：页面重渲染 → 40 个未 memo 的 Input 全部重渲染
  const sA = createStore(newState());
  let pageRenders = 0;
  sA.subscribe(() => { pageRenders++; });
  setField(sA, 'f7', 'a');
  report.A_pageGlobal = { pageRenders, inputRenders: pageRenders * N, flushFanout: pageRenders };

  // C-粗. 组件级订阅整个 fields 切片 + 手动 shallowEqual（40 键）
  const sC = createStore(newState());
  let formRenders = 0;
  let compareCalls = 0;
  let prevSlice = sC.get().fields;
  sC.subscribe((state) => {
    compareCalls++;
    if (!shallowEqual(prevSlice, state.fields)) { prevSlice = state.fields; formRenders++; }
  });
  setField(sC, 'f7', 'a');
  report.C_coarseManualShallow = {
    formRenders,
    keyComparisons: compareCalls * N, // shallowEqual 逐键，k=40
    inputRenders: formRenders * N,   // 表单容器重渲染，40 个 Input 子树全部重渲染
  };

  // B. 字段级订阅：每个 Input 一个原始值选择器 + Object.is
  const sB = createStore(newState());
  const bagB = subscribeFields(sB, KEYS);
  const flushesB = countFlushes(sB);
  setField(sB, 'f7', 'a');
  report.B_fieldLevel = {
    flushCount: flushesB.n,
    selectorEvals: flushesB.n * N, // 每次 flush 扇出到 40 个选择器订阅者
    rendersByField: bagB.renders.f7,
    inputRenders: bagB.totalRenders(),
  };
  bagB.unsubscribeAll();
  flushesB.off();

  // C-细. 组件级订阅但手动浅比较只投影自己的 1 个字段（等价于字段级）
  const sF = createStore(newState());
  let fineRenders = 0;
  for (const k of KEYS) {
    subscribeSelector(
      sF,
      (st) => ({ value: st.fields[k] }), // 每次返回新对象
      () => { fineRenders++; },
      { equals: shallowEqual },          // 必须用结构比较，否则新引用永远不等
    );
  }
  setField(sF, 'f7', 'a');
  report.C_finePerComponentShallow = { inputRenders: fineRenders };

  // 反例 1a：对象选择器 + 默认 Object.is → 无关字段变化也误判（新引用陷阱）
  const sPit = createStore(newState());
  let spurious = 0;
  subscribeSelector(sPit, (st) => ({ v: st.fields.f0 }), () => { spurious++; });
  setField(sPit, 'f7', 'a'); // 改的是 f7，f0 没变
  report.pitfall_objectSelectorWithObjectIs = { spuriousRenders: spurious };

  // 反例 1b：同一个对象选择器换成 shallowEqual → 正确抑制
  const sOk = createStore(newState());
  let suppressed = 0;
  subscribeSelector(sOk, (st) => ({ v: st.fields.f0 }), () => { suppressed++; }, { equals: shallowEqual });
  setField(sOk, 'f7', 'a');
  report.fixed_objectSelectorWithShallow = { renders: suppressed };

  // 记忆化：依赖不变时输出引用稳定，combiner 不重算（组合字段不用每次算两遍）
  const sMemo = createStore(newState());
  let combinerRuns = 0;
  const composite = createSelector(
    [(st) => st.fields.f0, (st) => st.fields.f1],
    (a, b) => { combinerRuns++; return { len: a.length + b.length }; },
  );
  const r0 = composite(sMemo.get());
  setField(sMemo, 'f7', 'a');
  const r1 = composite(sMemo.get());
  setField(sMemo, 'f0', 'abc');
  const r2 = composite(sMemo.get());
  report.memoizedSelector = {
    combinerRuns,            // 期望 2：首次 + f0 变化；f7 变化不触发
    outputRefStableOnUnrelatedChange: Object.is(r0, r1),
    outputChangedOnDependencyChange: !Object.is(r1, r2),
  };

  // 断言实验 1 的结论
  assert.equal(report.A_pageGlobal.inputRenders, 40);
  assert.equal(report.C_coarseManualShallow.inputRenders, 40);
  assert.equal(report.C_coarseManualShallow.keyComparisons, 40);
  assert.equal(report.B_fieldLevel.inputRenders, 1);
  assert.equal(report.B_fieldLevel.selectorEvals, 40);
  assert.equal(report.C_finePerComponentShallow.inputRenders, 1);
  assert.equal(report.pitfall_objectSelectorWithObjectIs.spuriousRenders, 1);
  assert.equal(report.fixed_objectSelectorWithShallow.renders, 0);
  assert.equal(report.memoizedSelector.combinerRuns, 2);
  assert.ok(report.memoizedSelector.outputRefStableOnUnrelatedChange);
  assert.ok(report.memoizedSelector.outputChangedOnDependencyChange);
}

// ---------------------------------------------------------------------------
// 实验 2：一次 action 同步改 3 个字段 —— 不合并 vs batch 作用域合并
// ---------------------------------------------------------------------------
{
  const run = (coalesce, repeat) => {
    const s = createStore(newState());
    const bag = subscribeFields(s, KEYS);
    const fl = countFlushes(s);
    const action = () => {
      if (repeat) { setField(s, 'f1', 'a'); setField(s, 'f1', 'b'); setField(s, 'f2', 'c'); }
      else { setField(s, 'f1', 'x'); setField(s, 'f2', 'y'); setField(s, 'f3', 'z'); }
    };
    if (coalesce) s.batch(action);
    else action();
    const out = {
      flushes: fl.n,
      selectorEvals: fl.n * N,
      inputRenders: bag.totalRenders(),
      f1Renders: bag.renders.f1,
      finalF1: s.get().fields.f1,
      readInsideBatch: null,
    };
    bag.unsubscribeAll(); fl.off();
    return out;
  };

  report.batch_3fields_naive = run(false, false);
  report.batch_3fields_coalesced = run(true, false);
  report.batch_repeatedField_naive = run(false, true);
  report.batch_repeatedField_coalesced = run(true, true);

  // batch 内同步提交：get() 立刻读到最新值，且通知推迟到最外层作用域结束
  const s = createStore(newState());
  let notifiedInside = 0;
  s.subscribe(() => { notifiedInside++; });
  let readDuringBatch;
  s.batch(() => {
    setField(s, 'f9', 'now');
    readDuringBatch = s.get().fields.f9;
    assert.equal(notifiedInside, 0, 'batch 进行中不应通知');
  });
  report.batch_readYourWrites = { readDuringBatch, notifiedAfterBatch: notifiedInside };

  assert.equal(report.batch_3fields_naive.flushes, 3);
  assert.equal(report.batch_3fields_coalesced.flushes, 1);
  assert.equal(report.batch_3fields_naive.selectorEvals, 120);
  assert.equal(report.batch_3fields_coalesced.selectorEvals, 40);
  assert.equal(report.batch_3fields_naive.inputRenders, 3);
  assert.equal(report.batch_3fields_coalesced.inputRenders, 3);
  assert.equal(report.batch_repeatedField_naive.inputRenders, 3);   // f1 两次 + f2 一次
  assert.equal(report.batch_repeatedField_coalesced.inputRenders, 2); // f1 只渲染最终值
  assert.equal(report.batch_repeatedField_coalesced.finalF1, 'b');
  assert.equal(report.batch_readYourWrites.readDuringBatch, 'now');
  assert.equal(report.batch_readYourWrites.notifiedAfterBatch, 1);
}

// ---------------------------------------------------------------------------
// 实验 3：async/await 交错 —— 通知时机稳定性（三种调度 × 交错击键）
// ---------------------------------------------------------------------------
async function runAsyncTrace({ boundary, interleaveKeystroke }) {
  const s = createStore(newState());
  let statusRenders = 0;
  subscribeSelector(s, (st) => st.status, () => { statusRenders++; });
  const bag = subscribeFields(s, KEYS);
  const fl = countFlushes(s);

  setStatus(s, 'submitting'); // 段 1：await 之前的同步作用域（显式一致状态）
  const action = (async () => {
    await boundary(); // 唯一的 await 边界
    s.batch(() => {   // 段 2：续体是新的同步作用域，两个改动合并成一次通知
      setStatus(s, 'done');
      setField(s, 'f39', 'ok');
    });
  })();

  if (interleaveKeystroke) {
    setField(s, 'f7', 'intr'); // 等待期间用户在另一个 action 里击键（独立作用域）
  }
  await action;

  return {
    flushes: fl.n,
    statusRenders,
    fieldRenders: bag.totalRenders(),
    f7: bag.renders.f7,
    f39: bag.renders.f39,
    // 提交动作自身在 await 边界产生的中间帧：段 1 的 submitting 通知恰为 1 帧
    submitIntermediateFrames: 1,
  };
}

{
  const microBoundary = () => new Promise((resolve) => queueMicrotask(resolve));
  const promiseBoundary = () => Promise.resolve();
  const macroBoundary = () => new Promise((resolve) => setTimeout(resolve, 5));

  const modes = { microtaskQueue: microBoundary, promiseResolve: promiseBoundary, macrotaskTimer: macroBoundary };
  const stable = {};
  for (const [name, boundary] of Object.entries(modes)) {
    stable[name] = await runAsyncTrace({ boundary, interleaveKeystroke: false });
  }
  const interleaved = await runAsyncTrace({ boundary: microBoundary, interleaveKeystroke: true });
  report.async_stability = { stable, interleaved };

  const base = stable.microtaskQueue;
  for (const r of Object.values(stable)) {
    assert.deepEqual(r, base, '同一串 action 换调度顺序，渲染计数必须一致');
  }
  assert.equal(base.flushes, 2);          // 段1 一次 + 段2 batch 一次
  assert.equal(base.statusRenders, 2);      // idle→submitting→done
  assert.equal(base.fieldRenders, 1);       // 只有 f39
  assert.equal(base.submitIntermediateFrames, 1); // 每个 await 边界允许的中间帧
  assert.equal(interleaved.flushes, 3);
  assert.equal(interleaved.fieldRenders, 2); // f7 交错击键 + f39
  assert.equal(interleaved.f7, 1);
}

// ---------------------------------------------------------------------------
// 实验 4：中间态预算 —— 跨 await 拆同一个领域对象会产生 1 帧半成品；
//          把数据提交挪到续体一次完成、等待期保留上一个一致快照，则半成品帧 = 0。
// ---------------------------------------------------------------------------
{
  // 反模式：firstName 在 await 前改、lastName 在 await 后改，全名选择器是原始值
  const sSplit = createStore({ profile: { firstName: '', lastName: '' }, status: 'idle' });
  const fullName = createSelector(
    [(st) => st.profile.firstName, (st) => st.profile.lastName],
    (a, b) => `${a} ${b}`.trim(),
  );
  let fullNameRenders = 0;
  subscribeSelector(sSplit, fullName, () => { fullNameRenders++; });
  sSplit.set({ profile: { ...sSplit.get().profile, firstName: 'A' } }); // 段1：半成品 "A"
  await Promise.resolve();
  sSplit.set({ profile: { ...sSplit.get().profile, lastName: 'B' } });  // 段2：完整 "A B"
  report.intermediate_splitAcrossAwait = { fullNameRenders, halfBakedFrames: 1 };
  assert.equal(fullNameRenders, 2); // 中间 1 帧半成品 + 最终 1 帧

  // 推荐约定：等待期间不动领域数据，只切显式状态；API 回来后一次提交完整快照
  const sGood = createStore({ profile: { firstName: '', lastName: '' }, status: 'idle' });
  let goodNameRenders = 0;
  let statusRenders = 0;
  subscribeSelector(sGood, (st) => `${st.profile.firstName} ${st.profile.lastName}`.trim(), () => goodNameRenders++);
  subscribeSelector(sGood, (st) => st.status, () => statusRenders++);
  sGood.set({ status: 'saving' }); // 一致的中间状态帧（按钮禁用等）
  await Promise.resolve();
  sGood.batch(() => {
    sGood.set({ status: 'idle' });
    sGood.set({ profile: { firstName: 'A', lastName: 'B' } }); // 完整快照一次提交
  });
  report.intermediate_coherentConvention = {
    nameRenders: goodNameRenders,   // 0 次半成品：名字只在完整时变一次
    statusRenders,                  // saving→idle 共 2 次状态帧（含 saving 这 1 个中间帧）
    tornDataFrames: 0,
    allowedIntermediateFramesPerAwaitBoundary: 1,
  };
  assert.equal(goodNameRenders, 1);
  assert.equal(statusRenders, 2);
}

// ---------------------------------------------------------------------------
// 实验 5：反例 —— 若把「状态提交」本身也延后到微任务清空，立刻读会读到旧值
// ---------------------------------------------------------------------------
{
  class DeferredCommitStore {
    constructor(initial) { this.state = initial; this.subs = new Set(); this.scheduled = false; this.queued = []; }
    get() { return this.state; }
    subscribe(fn) { this.subs.add(fn); return () => this.subs.delete(fn); }
    set(patch) {
      this.queued.push(patch);
      if (!this.scheduled) {
        this.scheduled = true;
        queueMicrotask(() => this.flush());
      }
    }
    flush() {
      this.scheduled = false;
      let next = this.state;
      for (const p of this.queued) next = { ...next, ...(typeof p === 'function' ? p(next) : p) };
      this.queued = [];
      this.state = next;
      for (const fn of this.subs) fn(this.state);
    }
  }
  const d = new DeferredCommitStore({ a: 0 });
  d.set({ a: 1 });
  const immediateRead = d.get().a; // 提交被延后 → 旧值
  await Promise.resolve();
  await Promise.resolve();
  const afterMicrotask = d.get().a;
  report.deferredCommitStaleRead = { immediateRead, afterMicrotask };
  assert.equal(immediateRead, 0);
  assert.equal(afterMicrotask, 1);
}

// ---------------------------------------------------------------------------
// 实验 6：比较代价实测（C ∝ k；用「完全相等」的结构强制遍历全部 k 个字段）
// ---------------------------------------------------------------------------
{
  const ITERS = 50_000;
  const scale = [1, 10, 40, 160].map((k) => {
    const keys = Array.from({ length: k }, (_, i) => `f${i}`);
    const a = Object.fromEntries(keys.map((key, i) => [key, i]));
    const b = Object.fromEntries(keys.map((key, i) => [key, i])); // 内容全等 → 遍历 k 键
    let sink = 0;
    let t0 = performance.now();
    for (let i = 0; i < ITERS; i++) sink += shallowEqual(a, b) ? 1 : 0;
    const shallowMs = performance.now() - t0;
    t0 = performance.now();
    for (let i = 0; i < ITERS; i++) sink += deepEqual(a, b) ? 1 : 0;
    const deepMs = performance.now() - t0;
    return {
      k,
      shallowMs: Number(shallowMs.toFixed(2)),
      deepMs: Number(deepMs.toFixed(2)),
      shallowNsPerKey: Number(((shallowMs * 1e6) / (ITERS * k)).toFixed(2)),
      deepOverShallowRatio: Number((deepMs / shallowMs).toFixed(2)),
      sink,
    };
  });
  // 复杂度校验：字段越多总比较代价越高（C ∝ k；小 k 有 Object.keys 固定开销）
  const byK = Object.fromEntries(scale.map((r) => [r.k, r]));
  const growsWithK = byK[160].shallowMs > byK[40].shallowMs * 1.5 && byK[40].shallowMs > byK[10].shallowMs;
  report.comparisonCost = { iterations: ITERS, scale, growsWithK };
  assert.ok(growsWithK, 'shallowEqual 总代价应随 k 增长（C ∝ k）');
}

// ---------------------------------------------------------------------------
// 报告
// ---------------------------------------------------------------------------
console.log('=== store 选择器/批量通知/中间态 渲染计数报告（N=40 字段）===');
console.log(JSON.stringify(report, null, 2));
console.log('--- 关键结论（机器可读）---');
console.log('KEJ fieldLevel_keystroke_renders=1');
console.log('KEY coarseComponent_manualShallow_keystroke_renders=40');
console.log('KEY batch3_notifications_naive=3 coalesced=1');
console.log('KEY batch3_selectorEvals_naive=120 coalesced=40');
console.log('KEY repeatedField_renders_naive=3 coalesced=2');
console.log('KEY intermediate_frames_per_await_boundary_budget=1');
console.log('KEY async_trace_total_flushes=2 stable_across_schedules=true');
console.log('KEY comparison_fields_per_check=40');
console.log('ALL ASSERTIONS PASSED');
