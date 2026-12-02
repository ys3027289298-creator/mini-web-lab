
// 标准场景：3000 条消息、高度不固定、轨迹可重放、图片异步加载。
// 给 bench 报告和测试提供同一份“对照物”——所有数字都能从这里的原始数据
// 用独立的朴素算法重新算一遍，避免“函数拿自己的输出当参照”。

import {
  NOMINAL_ROW_H,
  DEFAULT_BUFFER_ROWS,
  FRAME_MS,
  createVirtualScroller,
  dynamicVisibleRange,
  bruteForceRange,
  replayScrollTrajectory,
  sameRenderedSets,
  recommendBufferRows,
  trajectoryMaxFrameDelta,
  maxFrameDistanceFromDeltas,
  withinTolerance,
  aspectPlaceholderHeight,
} from './virtual.mjs';

export const CANONICAL = Object.freeze({
  seed: 20261203,
  total: 3000,
  viewportH: 600,          // 消息面板视口高度（px）
  estimateH: NOMINAL_ROW_H, // 通用估算行高，也是缓冲公式的分母
  maxFrameScrollPx: 480,   // 轨迹单帧最大位移（峰值帧）
  bufferRows: DEFAULT_BUFFER_ROWS, // ceil(480 / 80) = 6
  frameMs: FRAME_MS,
  imageWidth: 320,
  imageRatios: Object.freeze([[16, 9], [4, 3], [1, 1], [3, 4]]),
  measureDelayFrames: 1,   // 渲染后下一帧拿到布局测量
  flingPeakFrame: 120,
  trajectoryFrames: 1100,
});

// 确定性伪随机：场景数据只由固定种子生成，重跑进程得到完全相同的消息。
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 生成 3000 条消息。三类内容高度差好几倍：
//  text 短/长文本；quote 引用块；image 带图（宽高比已知）。
// estimateH 是虚拟器在测量前用的高度；trueH 是测量/加载后的真实高度。
export function createMessages(seed = CANONICAL.seed) {
  const rng = mulberry32(seed);
  const messages = new Array(CANONICAL.total);
  const counts = { text: 0, quote: 0, image: 0 };
  for (let i = 0; i < CANONICAL.total; i++) {
    const roll = rng();
    const kind = roll < 0.62 ? 'text' : roll < 0.8 ? 'quote' : 'image';
    counts[kind]++;

    if (kind === 'text') {
      const lines = 1 + Math.floor(rng() * 6); // 1..6 行
      const trueH = 64 + lines * 20;           // 84..184
      messages[i] = { index: i, kind, lines, estimateH: CANONICAL.estimateH, trueH };
    } else if (kind === 'quote') {
      const lines = 1 + Math.floor(rng() * 5); // 1..5 行引用
      const trueH = 96 + lines * 22;           // 118..206
      messages[i] = { index: i, kind, lines, estimateH: CANONICAL.estimateH, trueH };
    } else {
      const [ratioW, ratioH] = CANONICAL.imageRatios[Math.floor(rng() * CANONICAL.imageRatios.length)];
      const imageBlockH = aspectPlaceholderHeight({ width: CANONICAL.imageWidth, ratioW, ratioH });
      const hasCaption = rng() < 0.5;
      const captionH = hasCaption ? 24 + Math.floor(rng() * 3) * 20 : 0;
      const trueH = 72 + imageBlockH + captionH;
      // 有宽高比占位时，初始预留高度就等于真实高度（图片块尺寸加载前已知）。
      const reservedH = trueH;
      messages[i] = {
        index: i, kind, ratioW, ratioH, imageBlockH, captionH,
        estimateH: CANONICAL.estimateH, // 无占位反例模式下由 runFullReplay 覆盖
        reservedH,
        trueH,
      };
    }
  }
  return { messages, counts };
}

// 生成一段滚动轨迹的逐帧增量（px/帧）。峰值严格等于 480，
// 其余帧在 360..480 间确定性起伏，开头慢启动、结尾减速，总位移足以扫过整个列表。
export function createDeltas() {
  const F = CANONICAL.trajectoryFrames;
  const deltas = new Array(F);
  for (let f = 0; f < F; f++) {
    const wave = 0.5 + 0.5 * Math.sin(f * 0.09 + 1.3);
    let d = Math.round(360 + 120 * wave); // 360..480
    if (f < 20) d = Math.round(20 + (d - 20) * (f / 20)); // 慢启动
    deltas[f] = d;
  }
  deltas[CANONICAL.flingPeakFrame] = CANONICAL.maxFrameScrollPx; // 峰值帧
  for (let f = F - 40; f < F; f++) {
    const k = (f - (F - 40)) / 40;
    deltas[f] = Math.round(deltas[f] * (1 - k) + 40 * k); // 尾部减速
  }
  return deltas;
}

function snapshot(plan, scrollTop) {
  return {
    start: plan.start,
    end: plan.end,
    firstVisible: plan.firstVisible,
    rendered: plan.items.map((item) => item.index),
  };
}

// 完整帧仿真：估算渲染 -> 到期测量回填 -> 锚定修正 -> 滚动 -> 规划。
// placeholder=true 时图片用宽高比占位（estimateH=reservedH）；
// false 是题面反例：图片无占位，加载完成才从 80 跳到真实高度，锚定连续触发。
export function runFullReplay({ placeholder = true, deltas = createDeltas() } = {}) {
  const { messages, counts } = createMessages();
  const estimates = messages.map((m) => (
    m.kind === 'image' && placeholder ? m.reservedH : m.estimateH
  ));

  const scroller = createVirtualScroller({
    total: messages.length,
    viewportH: CANONICAL.viewportH,
    estimates,
    estimateH: CANONICAL.estimateH,
    bufferRows: CANONICAL.bufferRows,
  });

  const due = new Map();
  const scheduled = new Set();
  const frames = [];
  const correctionLog = [];
  let maxAnchorPinError = 0;
  let clampedCorrections = 0;
  let imageCorrectionRounds = 0;

  const pushDue = (frame, measurement) => {
    if (!due.has(frame)) due.set(frame, []);
    due.get(frame).push(measurement);
  };

  function scheduleForPlan(plan, frame) {
    for (const item of plan.items) {
      const index = item.index;
      if (scheduled.has(index) || scroller.layout.isMeasured(index)) continue;
      scheduled.add(index);
      const msg = messages[index];
      if (msg.kind === 'image' && !placeholder) {
        // 图片异步加载：首帧渲染后再等 6 + 索引错开的帧数才“加载完成”，
        // 不同图片在不同帧完成 -> 高度修正与锚定连续触发多次。
        pushDue(frame + 6 + (index % 11), { index, height: msg.trueH, imageLoad: true });
      } else {
        // 文本/引用/有占位的图片：渲染后下一帧拿到布局实测。
        pushDue(frame + CANONICAL.measureDelayFrames, { index, height: msg.trueH });
      }
    }
  }

  const plan0 = scroller.plan();
  frames.push({ frame: 0, scrollTop: scroller.scrollTop, ...snapshot(plan0, scroller.scrollTop) });
  scheduleForPlan(plan0, 0);

  for (let f = 1; f <= deltas.length; f++) {
    const batch = due.get(f) || [];
    if (batch.length) {
      const result = scroller.measure(
        batch.map((m) => ({ index: m.index, height: m.height })),
        { frame: f },
      );
      due.delete(f);
      const c = result.correction;
      if (c) {
        correctionLog.push(c);
        if (c.clamped) clampedCorrections++;
        else {
          // 锚定后锚点在视口内的位置应与修正前完全一致。
          const pinError = Math.abs((c.anchorTopAfter - scroller.scrollTop) - c.anchorRelTop);
          maxAnchorPinError = Math.max(maxAnchorPinError, pinError);
        }
        if (batch.some((m) => m.imageLoad) && c.changedCount > 0) imageCorrectionRounds++;
      }
    }
    scroller.scrollBy(deltas[f - 1]);
    const plan = scroller.plan();
    frames.push({ frame: f, scrollTop: scroller.scrollTop, ...snapshot(plan, scroller.scrollTop) });
    scheduleForPlan(plan, f);
  }

  // 排空轨迹结束后才到期的测量（尾部图片/文本），让修正计数完整。
  const remainingFrames = [...due.keys()].filter((f) => f > deltas.length).sort((a, b) => a - b);
  for (const f of remainingFrames) {
    const batch = due.get(f) || [];
    const result = scroller.measure(batch.map((m) => ({ index: m.index, height: m.height })), { frame: f });
    due.delete(f);
    const c = result.correction;
    if (c) {
      correctionLog.push(c);
      if (c.clamped) clampedCorrections++;
      else {
        const pinError = Math.abs((c.anchorTopAfter - scroller.scrollTop) - c.anchorRelTop);
        maxAnchorPinError = Math.max(maxAnchorPinError, pinError);
      }
      if (batch.some((m) => m.imageLoad) && c.changedCount > 0) imageCorrectionRounds++;
    }
  }

  const renderedSizes = frames.map((fr) => fr.rendered.length);
  return {
    placeholder,
    counts,
    messages,
    deltas,
    frames,
    correctionLog,
    maxAnchorPinError,
    clampedCorrections,
    imageCorrectionRounds,
    totalHeight: scroller.layout.totalHeight(),
    bufferRows: scroller.bufferRows,
    maxRendered: Math.max(...renderedSizes),
    avgRendered: renderedSizes.reduce((a, b) => a + b, 0) / renderedSizes.length,
    framesCount: frames.length,
  };
}

// 手工构造的小高度表：前缀和与除法定位会给出不同起点，便于手写参照值。
// 高度：80, 200(引用), 80, 400(大图), 80, 120, 80, 80 ...
export const PROBE_HEIGHTS = Object.freeze([80, 200, 80, 400, 80, 120, 80, 80, 160, 80]);
export const PROBE_VIEWPORT_H = 200;
export const PROBE_SCROLL_TOP = 300;
export const PROBE_BUFFER_ROWS = 1;

// 一段绝对 scrollTop 采样轨迹（固定布局、无测量），用于“同轨迹重放集合一致”的直接验证。
export const PROBE_TRAJECTORY = Object.freeze([
  0, 80, 160, 280, 300, 360, 500, 760, 840, 960,
  1200, 1500, 1800, 2100, 2400, 2700, 3000, 3200, 3400, 3600,
]);

// 用核心的通用重放器跑冻结的测量事件，返回两次运行（用于确定性对照）。
export function runFrozenTrajectoryTwice() {
  const heights = PROBE_HEIGHTS;
  const base = {
    total: heights.length,
    viewportH: PROBE_VIEWPORT_H,
    estimateH: CANONICAL.estimateH,
    heights: undefined, // replayScrollTrajectory 用 estimates 初始化高度表
    estimates: heights,
    scrollTops: PROBE_TRAJECTORY,
    bufferRows: PROBE_BUFFER_ROWS,
    measurements: [
      { frame: 2, index: 1, height: 210 },
      { frame: 5, index: 3, height: 420 },
    ],
  };
  const runA = replayScrollTrajectory(base);
  const runB = replayScrollTrajectory({ ...base, measurements: base.measurements.map((m) => ({ ...m })) });
  return { runA, runB, equal: sameRenderedSets(runA, runB) };
}

// 汇总 bench / 测试共用的对照检查。所有参照数都在本函数里用独立朴素算法现算。
export function buildReport() {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), detail: String(detail) });

  // ---- 结论二：缓冲行数（独立从原始增量算最大帧位移，再套公式）----
  const deltas = createDeltas();
  let indepMaxDelta = 0;
  for (const d of deltas) indepMaxDelta = Math.max(indepMaxDelta, Math.abs(d));
  const indepBufferRows = Math.max(1, Math.ceil(indepMaxDelta / CANONICAL.estimateH - 1e-12));
  const formulaBufferRows = recommendBufferRows({
    maxFrameScrollPx: CANONICAL.maxFrameScrollPx,
    rowH: CANONICAL.estimateH,
  });
  add(
    '缓冲行数=ceil(单帧最大位移/行高)',
    indepMaxDelta === CANONICAL.maxFrameScrollPx
      && indepBufferRows === CANONICAL.bufferRows
      && formulaBufferRows === CANONICAL.bufferRows
      && DEFAULT_BUFFER_ROWS === CANONICAL.bufferRows
      && maxFrameDistanceFromDeltas(deltas) === indepMaxDelta
      && trajectoryMaxFrameDelta(deltas.map((d, i) => ({ frame: i, delta: d }))) === indepMaxDelta,
    `独立最大帧位移=${indepMaxDelta}px，行高=${CANONICAL.estimateH}px，缓冲行数=${indepBufferRows}（默认导出=${DEFAULT_BUFFER_ROWS}，公式函数=${formulaBufferRows}）`,
  );
  add(
    '缓冲行数与参照值误差不超过两成',
    withinTolerance(CANONICAL.bufferRows, indepBufferRows, 0.2),
    `实际=${CANONICAL.bufferRows}，参照=${indepBufferRows}，容差±20%`,
  );

  // ---- 结论一：动态范围 = 前缀二分 = 朴素扫描；且除法定位在变高表上是错的 ----
  const probeDynamic = dynamicVisibleRange({
    scrollTop: PROBE_SCROLL_TOP,
    viewportH: PROBE_VIEWPORT_H,
    heights: PROBE_HEIGHTS,
    estimateH: CANONICAL.estimateH,
    bufferRows: PROBE_BUFFER_ROWS,
  });
  const probeBrute = bruteForceRange({
    scrollTop: PROBE_SCROLL_TOP,
    viewportH: PROBE_VIEWPORT_H,
    heights: PROBE_HEIGHTS,
    estimateH: CANONICAL.estimateH,
    bufferRows: PROBE_BUFFER_ROWS,
  });
  add(
    '动态可视范围与 O(n) 朴素扫描完全一致',
    probeDynamic.start === probeBrute.start
      && probeDynamic.end === probeBrute.end
      && probeDynamic.firstVisible === probeBrute.firstVisible
      && probeDynamic.lastVisible === probeBrute.lastVisible
      && JSON.stringify(probeDynamic.items.map((i) => i.index))
        === JSON.stringify([...Array(probeBrute.end - probeBrute.start)].map((_, k) => probeBrute.start + k)),
    `scrollTop=${PROBE_SCROLL_TOP} vh=${PROBE_VIEWPORT_H} -> firstVisible=${probeDynamic.firstVisible} lastVisible=${probeDynamic.lastVisible} 渲染[${probeDynamic.start},${probeDynamic.end})=${probeDynamic.items.map((i) => i.index).join(',')}`,
  );
  // 固定行高除法在同一输入上给出不同的起点：300/80=3（落到 400 高的大图项），
  // 而前缀定位的真实首项是索引 2（200 高引用）。
  const naiveFirst = Math.floor(PROBE_SCROLL_TOP / CANONICAL.estimateH);
  add(
    '变高表上除法定位确实错位（证明必须动态测量）',
    naiveFirst === 3 && probeDynamic.firstVisible === 2 && naiveFirst !== probeDynamic.firstVisible,
    `除法首项=floor(300/80)=${naiveFirst}（对应 400px 大图），前缀二分首项=${probeDynamic.firstVisible}（200px 引用，区间[280,360)含 300）`,
  );

  // 在 3000 条消息的真实高度表上再核对一批滚动位置。
  const { messages } = createMessages();
  const trueHeights = messages.map((m) => m.trueH);
  let rangeOracleOk = true;
  const probeOffsets = [0, 1000, 50000, 120000, 240000, 360000, 460000];
  for (const y of probeOffsets) {
    const d = dynamicVisibleRange({ scrollTop: y, viewportH: CANONICAL.viewportH, heights: trueHeights, bufferRows: CANONICAL.bufferRows });
    const b = bruteForceRange({ scrollTop: y, viewportH: CANONICAL.viewportH, heights: trueHeights, bufferRows: CANONICAL.bufferRows });
    if (d.start !== b.start || d.end !== b.end || d.firstVisible !== b.firstVisible) rangeOracleOk = false;
  }
  add('3000 条真实高度表上多点位范围与朴素扫描一致', rangeOracleOk, `核对偏移点 ${probeOffsets.join(',')}`);

  // ---- 完整重放：占位 vs 无占位 ----
  const t0 = process.hrtime.bigint();
  const replayPlaceholderA = runFullReplay({ placeholder: true });
  const replayPlaceholderB = runFullReplay({ placeholder: true });
  const replayNoPlaceholder = runFullReplay({ placeholder: false });
  const replayMs = Number(process.hrtime.bigint() - t0) / 1e6;

  const setsEqual = JSON.stringify(replayPlaceholderA.frames.map((f) => f.rendered))
    === JSON.stringify(replayPlaceholderB.frames.map((f) => f.rendered));
  const corrEqual = JSON.stringify(replayPlaceholderA.correctionLog.map((c) => [c.frame, c.anchorIndex, c.scrollTopAfter, c.changedCount]))
    === JSON.stringify(replayPlaceholderB.correctionLog.map((c) => [c.frame, c.anchorIndex, c.scrollTopAfter, c.changedCount]));
  add(
    '同一段滚动轨迹重放两次渲染项集合完全相同',
    setsEqual && corrEqual,
    `两次占位重放各 ${replayPlaceholderA.framesCount} 帧，逐帧 rendered 集合与修正日志${setsEqual && corrEqual ? '一致' : '不一致'}`,
  );

  const frozen = runFrozenTrajectoryTwice();
  add('冻结轨迹 + 测量事件经核心重放器两次结果一致', frozen.equal, `runA=${frozen.runA.frames.length} 帧`);

  // ---- 结论三：修正时机与锚定 ----
  const maxLatency = replayPlaceholderA.correctionLog.reduce((m, c) => Math.max(m, c.latencyFrames), 0);
  const pinOk = replayPlaceholderA.maxAnchorPinError < 1e-6;
  add(
    '高度修正在测量当帧同步完成（延迟 0 帧，预算一帧 ' + FRAME_MS.toFixed(2) + 'ms）',
    maxLatency === 0,
    `最大修正延迟=${maxLatency} 帧；非边界锚定最大视口位置误差=${replayPlaceholderA.maxAnchorPinError.toExponential(2)}px；边界钳制修正=${replayPlaceholderA.clampedCorrections} 次`,
  );
  add(
    '锚定把可见第一项钉回原位',
    pinOk,
    `占位模式 ${replayPlaceholderA.correctionLog.length} 次修正，锚点位置误差 < 1e-6px（边界除外 ${replayPlaceholderA.clampedCorrections} 次）`,
  );
  add(
    '图片宽高比占位消除异步加载的连续修正',
    replayPlaceholderA.imageCorrectionRounds === 0
      && replayNoPlaceholder.imageCorrectionRounds > 0,
    `有占位：图片加载引发的修正轮次=${replayPlaceholderA.imageCorrectionRounds}；无占位反例：=${replayNoPlaceholder.imageCorrectionRounds}（图片高度 80 -> 最高 ${Math.max(...messages.filter((m) => m.kind === 'image').map((m) => m.trueH))}px，分散在不同帧加载）`,
  );

  // ---- 规模：3000 DOM -> 只渲染一屏加缓冲 ----
  add(
    '渲染节点数从 3000 降到可视区+缓冲区',
    replayPlaceholderA.maxRendered < 60 && replayPlaceholderA.maxRendered < CANONICAL.total / 20,
    `3000 条消息；单帧最多渲染 ${replayPlaceholderA.maxRendered} 项，平均 ${replayPlaceholderA.avgRendered.toFixed(1)} 项；三次完整重放总耗时 ${replayMs.toFixed(1)}ms`,
  );

  const passed = checks.every((c) => c.ok);
  return {
    passed,
    checks,
    canonical: CANONICAL,
    probe: { dynamic: probeDynamic, brute: probeBrute, naiveFirst },
    replay: {
      placeholder: replayPlaceholderA,
      placeholderRunB: replayPlaceholderB,
      noPlaceholder: replayNoPlaceholder,
      frozen,
      replayMs,
    },
  };
}
