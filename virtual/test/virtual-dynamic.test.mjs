
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  visibleRange,
  totalHeight,
  estimateOffset,
  adjustScrollForInsert,
  withinTolerance,
  recommendBufferRows,
  bufferRowsFromTrajectory,
  trajectoryMaxFrameDelta,
  maxFrameDistanceFromDeltas,
  prefixOffsets,
  indexAtOffset,
  lastItemTopBefore,
  dynamicVisibleRange,
  bruteForceRange,
  VariableHeightLayout,
  anchorScrollTop,
  createVirtualScroller,
  replayScrollTrajectory,
  sameRenderedSets,
  aspectPlaceholderHeight,
  DEFAULT_BUFFER_ROWS,
  NOMINAL_ROW_H,
  FRAME_MS,
  VIRTUAL_SCROLL_CONCLUSIONS,
} from '../src/virtual.mjs';
import {
  CANONICAL,
  PROBE_HEIGHTS,
  PROBE_VIEWPORT_H,
  PROBE_SCROLL_TOP,
  PROBE_BUFFER_ROWS,
  PROBE_TRAJECTORY,
  createDeltas,
  createMessages,
  runFullReplay,
  runFrozenTrajectoryTwice,
  buildReport,
} from '../src/scenario.mjs';

// ---------------------------------------------------------------------------
// 旧固定行高接口：行为不能回归（原 virtual.test.mjs 之外再锁一次导出）
// ---------------------------------------------------------------------------
test('旧接口仍然是固定行高语义', () => {
  assert.deepEqual(visibleRange({ scrollTop: 200, viewportH: 100, rowH: 20, total: 100 }), {
    start: 8, end: 17, offset: 160,
  });
  assert.equal(totalHeight(100, 20), 2000);
  assert.equal(estimateOffset(3, [10, 20], 5), 35);
  assert.equal(adjustScrollForInsert(100, 0, 20, 1), 120);
});

// ---------------------------------------------------------------------------
// 结论二：缓冲行数 = 一帧最大滚动距离 / 行高
// ---------------------------------------------------------------------------
test('缓冲行数按公式向上取整，整除边界不多算', () => {
  assert.equal(recommendBufferRows({ maxFrameScrollPx: 480, rowH: 80 }), 6);
  assert.equal(recommendBufferRows({ maxFrameScrollPx: 500, rowH: 80 }), 7); // ceil(6.25)
  assert.equal(recommendBufferRows({ maxFrameScrollPx: 600, rowH: 100 }), 6);
  assert.equal(recommendBufferRows({ maxFrameScrollPx: 400, rowH: 80 }), 5); // 正好 5 行
  assert.equal(recommendBufferRows({ maxFrameScrollPx: 10, rowH: 80 }), 1); // 至少 1 行
});

test('非法参数回退到最小缓冲而不是 NaN', () => {
  assert.equal(recommendBufferRows({ maxFrameScrollPx: 0, rowH: 80 }), 1);
  assert.equal(recommendBufferRows({ maxFrameScrollPx: 480, rowH: 0 }), 1);
  assert.equal(recommendBufferRows({}), 1);
});

test('标准口径默认缓冲 6 行，且相对独立参照在两成内', () => {
  // 参照值在测试里独立写死，不引用实现里的常量推导。
  const reference = Math.ceil(CANONICAL.maxFrameScrollPx / NOMINAL_ROW_H);
  assert.equal(reference, 6);
  assert.equal(DEFAULT_BUFFER_ROWS, 6);
  assert.ok(withinTolerance(DEFAULT_BUFFER_ROWS, reference, 0.2));
  assert.ok(withinTolerance(5, 6, 0.2));  // 两成下界
  assert.ok(withinTolerance(7, 6, 0.2));  // 两成上界
  assert.ok(!withinTolerance(4, 6, 0.2));
});

test('从轨迹求单帧最大位移并换算缓冲', () => {
  assert.equal(maxFrameDistanceFromDeltas([10, 480, 120, -300]), 480);
  assert.equal(trajectoryMaxFrameDelta([0, 80, 160, 300, 360]), 140); // 300->360
  assert.equal(trajectoryMaxFrameDelta([{ scrollTop: 0 }, { scrollTop: 500 }, { scrollTop: 520 }]), 500);
  assert.equal(trajectoryMaxFrameDelta([{ delta: 12 }, { delta: -480 }, { delta: 9 }]), 480);
  assert.equal(bufferRowsFromTrajectory([{ delta: 480 }], { rowH: 80 }), 6);
  const deltas = createDeltas();
  assert.equal(maxFrameDistanceFromDeltas(deltas), CANONICAL.maxFrameScrollPx);
  assert.equal(bufferRowsFromTrajectory(deltas.map((d) => ({ delta: d })), { rowH: 80 }), 6);
});

// ---------------------------------------------------------------------------
// 结论一：动态范围用前缀和二分，且与朴素扫描一致
// ---------------------------------------------------------------------------
test('前缀偏移与二分定位的边界正确', () => {
  const prefix = prefixOffsets(PROBE_HEIGHTS, 80);
  assert.deepEqual(prefix, [0, 80, 280, 360, 760, 840, 960, 1040, 1120, 1280, 1360]);
  assert.equal(indexAtOffset(prefix, 0), 0);
  assert.equal(indexAtOffset(prefix, 79.9), 0);
  assert.equal(indexAtOffset(prefix, 80), 1);   // 边界归从该偏移开始的项
  assert.equal(indexAtOffset(prefix, 299), 2);  // 300 落在 200 高引用项 [280,360)
  assert.equal(indexAtOffset(prefix, 300), 2);
  assert.equal(indexAtOffset(prefix, 360), 3);
  assert.equal(indexAtOffset(prefix, 99999), 9); // 超出总高落到最后一项
});

test('视口下沿恰好在项边界时，lastVisible 与朴素扫描同口径（不含边界外项）', () => {
  const prefix = prefixOffsets([80, 200, 80, 400], 80); // [0,80,280,360,760]
  assert.equal(lastItemTopBefore(prefix, 280), 1); // bottom=prefix[2]：最后顶部严格在上的是项1
  assert.equal(lastItemTopBefore(prefix, 281), 2); // bottom 进入项2
  assert.equal(lastItemTopBefore(prefix, 9999), 3);
  // 端到端：scrollTop=80、viewportH=200 -> bottom=280 正好是项2 顶部
  const r = dynamicVisibleRange({ scrollTop: 80, viewportH: 200, heights: [80, 200, 80, 400], bufferRows: 0 });
  const b = bruteForceRange({ scrollTop: 80, viewportH: 200, heights: [80, 200, 80, 400], bufferRows: 0 });
  assert.equal(r.lastVisible, 1);
  assert.equal(b.lastVisible, 1);
  assert.deepEqual(r.items.map((i) => i.index), [1]); // scrollTop=80 正是项1 顶部，无缓冲时只渲染项1
});

test('手工探针：变高表上动态窗口是 [1,5) 而除法会错位', () => {
  const r = dynamicVisibleRange({
    scrollTop: PROBE_SCROLL_TOP,
    viewportH: PROBE_VIEWPORT_H,
    heights: PROBE_HEIGHTS,
    estimateH: 80,
    bufferRows: PROBE_BUFFER_ROWS,
  });
  assert.equal(r.firstVisible, 2);
  assert.equal(r.lastVisible, 3);
  assert.equal(r.start, 1);
  assert.equal(r.end, 5);
  assert.deepEqual(r.items.map((i) => i.index), [1, 2, 3, 4]);
  assert.equal(r.items[1].top, 280);          // 索引 2 的顶部
  assert.equal(r.items[1].topInViewport, -20); // 280 - 300，顶部被裁掉 20px
  assert.equal(Math.floor(PROBE_SCROLL_TOP / 80), 3); // 固定行高除法错指索引 3
});

test('动态范围在大量确定性随机高度表上与 O(n) 朴素扫描一致', () => {
  let seed = 12345;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  for (let caseId = 0; caseId < 60; caseId++) {
    const n = 1 + Math.floor(rnd() * 200);
    const heights = Array.from({ length: n }, () => 20 + Math.floor(rnd() * 400));
    const viewportH = 100 + Math.floor(rnd() * 800);
    const totalH = heights.reduce((a, b) => a + b, 0);
    const bufferRows = Math.floor(rnd() * 8);
    for (const scrollTop of [0, rnd() * totalH, totalH - 1, totalH + 500]) {
      const d = dynamicVisibleRange({ scrollTop, viewportH, heights, bufferRows });
      const b = bruteForceRange({ scrollTop, viewportH, heights, bufferRows });
      assert.equal(d.start, b.start, `case ${caseId} scroll=${scrollTop}`);
      assert.equal(d.end, b.end);
      assert.equal(d.firstVisible, b.firstVisible);
      assert.equal(d.lastVisible, b.lastVisible);
      // 返回的项索引连续且正好覆盖 [start,end)
      assert.deepEqual(d.items.map((i) => i.index), Array.from({ length: d.end - d.start }, (_, k) => d.start + k));
    }
  }
});

test('边界：空表/非法视口返回空窗口，缓冲在首尾被夹紧', () => {
  assert.deepEqual(
    dynamicVisibleRange({ scrollTop: 0, viewportH: 100, heights: [], bufferRows: 3 }),
    expectEmpty(),
  );
  const r = dynamicVisibleRange({ scrollTop: 0, viewportH: 100, heights: [80, 80], bufferRows: 9 });
  assert.equal(r.start, 0);
  assert.equal(r.end, 2);
  const r2 = dynamicVisibleRange({ scrollTop: 99999, viewportH: 100, heights: [80, 80], bufferRows: 9 });
  assert.equal(r2.start, 0);
  assert.equal(r2.end, 2);
});

function expectEmpty() {
  return {
    start: 0, end: 0, count: 0, firstVisible: 0, lastVisible: 0, anchor: 0,
    offset: 0, scrollTop: 0, viewportH: 100, totalHeight: 0,
    bufferRows: 3, bufferTopPx: 0, bufferBottomPx: 0, items: [],
  };
}

// ---------------------------------------------------------------------------
// 测量回填与高度表
// ---------------------------------------------------------------------------
test('HeightTable 初始用估算、测量后回填并让前缀失效重建', () => {
  const layout = new VariableHeightLayout(3, { estimateH: 80 });
  assert.deepEqual(layout.heights, [80, 80, 80]);
  assert.equal(layout.totalHeight(), 240);
  const r = layout.setMeasured(1, 200);
  assert.equal(r.changed, true);
  assert.equal(r.delta, 120);
  assert.equal(layout.offsetOf(2), 280); // 80 + 200
  assert.equal(layout.totalHeight(), 360);
  assert.equal(layout.isMeasured(1), true);
  // 重复测量同值不算变更
  assert.equal(layout.setMeasured(1, 200).changed, false);
  // 非法/越界不改表
  assert.equal(layout.setMeasured(1, 0).changed, false);
  assert.equal(layout.setMeasured(99, 100).reason, 'index-out-of-range');
  assert.equal(layout.totalHeight(), 360);
});

test('图片宽高比占位高度在加载前就是确定值', () => {
  assert.equal(aspectPlaceholderHeight({ width: 320, ratioW: 16, ratioH: 9 }), 180);
  assert.equal(aspectPlaceholderHeight({ width: 320, ratioW: 4, ratioH: 3 }), 240);
  assert.equal(aspectPlaceholderHeight({ width: 320, ratioW: 1, ratioH: 1 }), 320);
  assert.equal(aspectPlaceholderHeight({ width: 0 }), NOMINAL_ROW_H);
});

// ---------------------------------------------------------------------------
// 结论三：高度修正时机 + 锚定
// ---------------------------------------------------------------------------
test('anchorScrollTop 把锚点钉回原视口位置（手算参照）', () => {
  // 旧前缀：项0=80，项1=200 -> prefixBefore[2]=280；scrollTop=300 时锚点项2 的相对位置 -20。
  const before = [0, 80, 280, 360, 760];
  // 项1 从 200 涨到 300 -> 新前缀 prefixAfter[2]=380。
  const after = [0, 80, 380, 460, 860];
  const pinned = anchorScrollTop({ scrollTop: 300, anchorIndex: 2, prefixBefore: before, prefixAfter: after });
  assert.equal(pinned.anchorRelTop, -20);
  assert.equal(pinned.scrollTop, 400); // 380 - (-20)
  assert.equal(pinned.delta, 100);
  // 修正后锚点在视口内的位置仍是 -20。
  assert.equal(after[2] - pinned.scrollTop, -20);
});

test('前缀缓存：滚动规划不重建前缀，测量改高度才失效重建', () => {
  const scroller = createVirtualScroller({ total: 3000, viewportH: 600, estimateH: 80, bufferRows: 6 });
  const prefixBefore = scroller.layout.prefix();
  scroller.plan();
  scroller.scrollBy(123);
  scroller.plan();
  assert.equal(scroller.layout.prefix(), prefixBefore); // 滚动帧复用同一前缀
  scroller.measure([{ index: 100, height: 240 }], { frame: 1 });
  assert.notEqual(scroller.layout.prefix(), prefixBefore); // 高度变化后重建
  assert.equal(scroller.layout.offsetOf(101), 101 * 80 + 160); // 前 101 项含第100项的 +160
});

test('控制器：测量上方项高度后自动锚定，锚点视口位置不变', () => {
  const scroller = createVirtualScroller({
    total: PROBE_HEIGHTS.length,
    viewportH: PROBE_VIEWPORT_H,
    estimateH: 80,
    estimates: PROBE_HEIGHTS,
    bufferRows: PROBE_BUFFER_ROWS,
    scrollTop: PROBE_SCROLL_TOP,
  });
  const planBefore = scroller.plan();
  assert.equal(planBefore.firstVisible, 2);
  const anchorRelBefore = planBefore.items.find((i) => i.index === 2).topInViewport;
  assert.equal(anchorRelBefore, -20);

  const { correction, plan } = scroller.measure([{ index: 1, height: 300 }], { frame: 3 });
  assert.equal(correction.changedCount, 1);
  assert.equal(correction.scrollTopAfter, 400);
  const anchorAfter = plan.items.find((i) => i.index === 2);
  assert.ok(anchorAfter);
  assert.equal(anchorAfter.topInViewport, anchorRelBefore); // 钉住
  assert.equal(correction.latencyFrames, 0); // 当帧修正
});

test('多张异步图片在锚点上方连续加载，锚定每一次都把首项钉住', () => {
  // 模拟无占位反例：10 个等估算 80 的项，锚点是索引 5（scrollTop=420，锚点顶部 400，rel=-20）。
  // 索引 1/2/3 是锚点上方的图片，陆续从 80 加载到 260/200/420，每次都抬高锚点前缀。
  const heights = new Array(10).fill(80);
  const scroller = createVirtualScroller({ total: 10, viewportH: 240, estimates: heights, bufferRows: 1 });
  scroller.scrollTo(420);
  assert.equal(scroller.plan().firstVisible, 5);

  const loads = [
    { frame: 1, index: 1, height: 260, expectScroll: 600 },
    { frame: 2, index: 2, height: 200, expectScroll: 720 },
    { frame: 3, index: 3, height: 420, expectScroll: 1060 },
  ];
  const pinErrors = [];
  for (const load of loads) {
    const before = scroller.plan();
    const anchor = before.firstVisible;
    const relBefore = before.items.find((i) => i.index === anchor).topInViewport;
    const { correction, plan } = scroller.measure([load], { frame: load.frame });
    assert.equal(correction.anchorIndex, 5);
    assert.equal(scroller.scrollTop, load.expectScroll); // 手算的锚定后滚动位置
    const anchorItem = plan.items.find((i) => i.index === correction.anchorIndex);
    const relAfter = anchorItem.topInViewport;
    pinErrors.push(Math.abs(relAfter - relBefore));
    assert.equal(relAfter, -20); // 锚点视口位置三次都不变
  }
  assert.deepEqual(pinErrors.every((e) => e < 1e-9), true);
  assert.equal(scroller.corrections.length, 3);
});

// ---------------------------------------------------------------------------
// 确定性：同轨迹重放两次，渲染项集合相同
// ---------------------------------------------------------------------------
test('核心重放器：冻结轨迹两次运行的渲染集合逐帧相同', () => {
  const input = {
    total: PROBE_HEIGHTS.length,
    viewportH: PROBE_VIEWPORT_H,
    estimates: PROBE_HEIGHTS,
    scrollTops: PROBE_TRAJECTORY,
    bufferRows: PROBE_BUFFER_ROWS,
    measurements: [
      { frame: 2, index: 1, height: 210 },
      { frame: 5, index: 3, height: 420 },
    ],
  };
  const a = replayScrollTrajectory(input);
  const b = replayScrollTrajectory({ ...input, measurements: input.measurements.map((m) => ({ ...m })) });
  assert.ok(sameRenderedSets(a, b));
  assert.deepEqual(a.renderedSets, b.renderedSets);
  // 每帧集合都落在 [start,end) 且非空（除了极端非法输入）
  for (const frame of a.frames) {
    assert.ok(frame.rendered.length > 0);
    for (const idx of frame.rendered) assert.ok(idx >= 0 && idx < PROBE_HEIGHTS.length);
  }
});

test('标准 3000 消息完整重放两次：渲染集合与修正日志完全一致', () => {
  const a = runFullReplay({ placeholder: true });
  const b = runFullReplay({ placeholder: true });
  assert.equal(a.frames.length, b.frames.length);
  assert.deepEqual(a.frames.map((f) => f.rendered), b.frames.map((f) => f.rendered));
  assert.deepEqual(
    a.correctionLog.map((c) => [c.frame, c.anchorIndex, c.scrollTopAfter, c.delta, c.changedCount]),
    b.correctionLog.map((c) => [c.frame, c.anchorIndex, c.scrollTopAfter, c.delta, c.changedCount]),
  );
});

test('标准场景规模与反例行为：最多渲染十几项；占位消除图片修正风暴', () => {
  const ph = runFullReplay({ placeholder: true });
  const no = runFullReplay({ placeholder: false });
  assert.equal(CANONICAL.total, 3000);
  assert.ok(ph.maxRendered < 60, `maxRendered=${ph.maxRendered}`);
  assert.ok(ph.maxRendered < 3000 / 20);
  assert.equal(ph.imageCorrectionRounds, 0);
  assert.ok(no.imageCorrectionRounds > 100); // 630 张图分散加载，连续多轮
  assert.ok(ph.maxAnchorPinError < 1e-6);
  assert.ok(ph.correctionLog.every((c) => c.latencyFrames === 0));
});

test('场景对照报告的全部检查通过（bench 的断言在测试里也锁一遍）', () => {
  const report = buildReport();
  const failed = report.checks.filter((c) => !c.ok);
  assert.equal(report.passed, true, `失败检查：${failed.map((c) => `${c.name} -- ${c.detail}`).join(' | ')}`);
});

test('场景数据本身确定性：两次生成的消息高度表一致', () => {
  const a = createMessages(777);
  const b = createMessages(777);
  assert.deepEqual(a.messages.map((m) => m.trueH), b.messages.map((m) => m.trueH));
  assert.notDeepEqual(createMessages(1).messages.map((m) => m.trueH), createMessages(2).messages.map((m) => m.trueH));
});

test('帧时长口径是 16.67ms 量级，修正预算一帧', () => {
  assert.ok(Math.abs(FRAME_MS - 16.6667) < 0.01);
});

test('三个结论的集中口径与实现一致，且 heights 别名可初始化高度表', () => {
  const c = VIRTUAL_SCROLL_CONCLUSIONS;
  assert.equal(c.bufferRows, 6);
  assert.equal(c.maxFrameScrollPx / c.rowH, 6);
  assert.equal(c.correctionTiming.latencyFrames, 0);
  assert.equal(c.tolerance, 0.2);
  assert.equal(c.replayDeterministic, true);
  // 用 heights 而非 estimates 传初始高度也能工作
  const scroller = createVirtualScroller({ total: 3, viewportH: 100, heights: [80, 200, 80], bufferRows: 0 });
  const plan = scroller.plan();
  assert.equal(plan.firstVisible, 0);
  assert.deepEqual(plan.items.map((i) => i.index), [0, 1]); // 视口 100 只盖住项0 和项1 的开头
  assert.equal(plan.items[1]?.height, 200);
  assert.equal(plan.end, 2);
});
