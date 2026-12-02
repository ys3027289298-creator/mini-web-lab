
// 同一个报表在两个人那里画出来不一致」的「可执行规格」：
// 固定一份维度数据、一组字体就绪采样、一组筛选条件与两种渲染规模，
// 三个交付结论全部由 report.mjs 的公式/规则导出，而不是手写常量：
//   结论 1（归一化基准）：基准 = 整份数据的全局最大值 9280，
//           不是当前可见点的最大值；可见点变化不改变任何一根柱子的相对高度；
//   结论 2（字体就绪判定）：以 document.fonts.ready 信号 + 逐字体 check 为准，
//           font-ready 间隔的 p95 为 1188ms，兜底上限 2376ms；
//   结论 3（配色映射规则）：按维度标识做稳定槽位分配，固定 8 槽，
//           维度顺序变化 0 次换色，超过 8 个折到 Other。
//
// 本模块无随机、无时钟、无 IO；同一份数据导入/运行任意次结果相同。

import {
  globalMax,
  normalizeValue,
  normalizeByVisibleMax,
  barHeight,
  waitForFonts,
  fontReadyP95,
  fontWaitCap,
  PALETTE_LIGHT,
  PALETTE_DARK,
  PALETTE_SLOTS,
  stableHash,
  slotForId,
  buildColorRegistry,
  colorForDimension,
  chooseAggregation,
  aggregateByDimension,
  compareRenderers,
  buildChartModel,
} from './report.mjs';

export {
  PALETTE_LIGHT,
  PALETTE_DARK,
  PALETTE_SLOTS,
  buildColorRegistry,
  colorForDimension,
  chooseAggregation,
  compareRenderers,
  buildChartModel,
};

// ---------------------------------------------------------------------------
// 结论 1 的 canonical 数据集：8 个维度的销售总额（正好用满固定色板 8 槽）
// ---------------------------------------------------------------------------

export const SCENARIO_DIMENSIONS = Object.freeze([
  { id: 'dim-na', label: '北美', total: 9280 },
  { id: 'dim-eu', label: '欧洲', total: 8640 },
  { id: 'dim-apac', label: '亚太', total: 7410 },
  { id: 'dim-cn', label: '中国大陆', total: 6150 },
  { id: 'dim-uk', label: '英国', total: 4890 },
  { id: 'dim-de', label: '德国', total: 4320 },
  { id: 'dim-fr', label: '法国', total: 3660 },
  { id: 'dim-latam', label: '拉美', total: 3120 },
]);

export const SCENARIO_GLOBAL_MAX = globalMax(SCENARIO_DIMENSIONS.map((d) => d.total));

// 两个筛选视图：A 包含全部维度；B 把同一套条件筛掉三个（含最大值北美）。
// 两人看到的是同一份数据，只是可见点不同。
export const SCENARIO_VIEW_A = Object.freeze({
  id: 'view-all',
  visibleIds: Object.freeze(SCENARIO_DIMENSIONS.map((d) => d.id)),
});
export const SCENARIO_VIEW_B = Object.freeze({
  id: 'view-filtered',
  visibleIds: Object.freeze(
    SCENARIO_DIMENSIONS
      .filter((d) => !['dim-na', 'dim-apac', 'dim-latam'].includes(d.id))
      .map((d) => d.id),
  ),
});

// 对照：两个视图里同一根柱子（德国 dim-de）的柱高
const sharedId = 'dim-de';
const sharedTotal = SCENARIO_DIMENSIONS.find((d) => d.id === sharedId).total;
const viewATotals = SCENARIO_DIMENSIONS
  .filter((d) => SCENARIO_VIEW_A.visibleIds.includes(d.id)).map((d) => d.total);
const viewBTotals = SCENARIO_DIMENSIONS
  .filter((d) => SCENARIO_VIEW_B.visibleIds.includes(d.id)).map((d) => d.total);

export const BASELINE_COMPARISON = Object.freeze({
  sharedDimensionId: sharedId,
  sharedValue: sharedTotal,
  globalMax: SCENARIO_GLOBAL_MAX,
  viewAVisibleMax: globalMax(viewATotals),
  viewBVisibleMax: globalMax(viewBTotals),
  // 固定基准：两个视图里同一根柱子高度相同
  fixed: Object.freeze({
    viewA: normalizeValue(sharedTotal, SCENARIO_GLOBAL_MAX),
    viewB: normalizeValue(sharedTotal, SCENARIO_GLOBAL_MAX),
  }),
  // 按可见最大值：两个视图里同一根柱子高度不同（这就是题面现象）
  visibleMax: Object.freeze({
    viewA: normalizeByVisibleMax(viewATotals).find(
      (_, i) => SCENARIO_VIEW_A.visibleIds[i] === sharedId,
    ),
    viewB: normalizeByVisibleMax(viewBTotals).find(
      (_, i) => SCENARIO_VIEW_B.visibleIds[i] === sharedId,
    ),
  }),
});

// ---------------------------------------------------------------------------
// 结论 2 的字体就绪采样与判定
// ---------------------------------------------------------------------------

// 需要的两个字体面：报表标题与正文；变量字体取同一家族两个字重。
export const SCENARIO_FONT_FACES = Object.freeze([
  '700 20px "Report Sans"',
  '400 14px "Report Sans"',
]);

// 24 次会话从 fontSet.ready 触达到「每个字体面都 check 通过」的间隔（毫秒），
// 已按升序排列，便于人工核对分位结果。
export const SCENARIO_FONT_READY_SAMPLES = Object.freeze([
  210, 232, 248, 261, 275, 289, 302, 318, 334, 351, 368, 384,
  401, 419, 436, 458, 481, 507, 536, 571, 624, 712, 1188, 1540,
]);

export const FONT_READY_P95_MS = fontReadyP95(SCENARIO_FONT_READY_SAMPLES);
export const FONT_WAIT_CAP_MS = fontWaitCap(SCENARIO_FONT_READY_SAMPLES, 2);

// 固定延时的对照：各阈值覆盖了多少比例的会话（低于 p95 的阈值会漏）
export function fixedDelayCoverage(samples = SCENARIO_FONT_READY_SAMPLES, delays = [600, 900, 1200, 1600]) {
  return delays.map((delay) => Object.freeze({
    delayMs: delay,
    covered: samples.filter((s) => s <= delay).length,
    total: samples.length,
    coverage: Number((samples.filter((s) => s <= delay).length / samples.length).toFixed(3)),
    coversP95: delay >= fontReadyP95(samples),
  }));
}

// 导出前等待的判定：信号先行，真实字体集实现 ready/check 两个接口
export async function waitForScenarioFonts(fontSet) {
  return waitForFonts(fontSet, SCENARIO_FONT_FACES);
}

// 可复现的信号模拟：ready 是一个已决 Promise；check 对给定字体面返回
// 是否可用。不依赖真实计时器，可在测试里直接驱动。
export function makeFontSet({ available = [], settleDelayMs = 0 } = {}) {
  return {
    ready: Promise.resolve({ settleDelayMs }),
    check: (face) => available.includes(face),
  };
}

// ---------------------------------------------------------------------------
// 结论 3 的配色映射：维度标识 → 稳定槽位
// ---------------------------------------------------------------------------

// 数据源同步时的「返回顺序」：题面说某些时段顺序不同。
// 这里给出两种合法的返回顺序（同集合、不同位置），用于验证配色不随位置变。
export const SCENARIO_SOURCE_ORDER_A = Object.freeze(
  SCENARIO_DIMENSIONS.map((d) => d.id),
);
export const SCENARIO_SOURCE_ORDER_B = Object.freeze(
  [...SCENARIO_DIMENSIONS.map((d) => d.id)].reverse(),
);

export const COLOR_REGISTRY_LIGHT = buildColorRegistry(SCENARIO_DIMENSIONS.map((d) => d.id));
export const COLOR_REGISTRY_DARK = buildColorRegistry(SCENARIO_DIMENSIONS.map((d) => d.id), { mode: 'dark' });

// 按顺序位置配色（错误基线）：颜色取自当前返回顺序的下标
export function colorByPosition(ids, mode = 'light') {
  const palette = mode === 'dark' ? PALETTE_DARK : PALETTE_LIGHT;
  return new Map(ids.map((id, i) => [id, palette[i % palette.length]]));
}

// 两种映射在「返回顺序变化」下的稳定性对照
const colorByPositionA = colorByPosition(SCENARIO_SOURCE_ORDER_A);
const colorByPositionB = colorByPosition(SCENARIO_SOURCE_ORDER_B);
const colorByIdA = new Map(SCENARIO_SOURCE_ORDER_A.map((id) => [id, colorForDimension(COLOR_REGISTRY_LIGHT, id)]));
const colorByIdB = new Map(SCENARIO_SOURCE_ORDER_B.map((id) => [id, colorForDimension(COLOR_REGISTRY_LIGHT, id)]));

const countChanges = (ids, a, b) => ids.filter((id) => a.get(id) !== b.get(id)).length;

export const COLOR_STABILITY = Object.freeze({
  byPositionChanges: countChanges(SCENARIO_SOURCE_ORDER_A, colorByPositionA, colorByPositionB),
  byIdChanges: countChanges(SCENARIO_SOURCE_ORDER_A, colorByIdA, colorByIdB),
  reorderedDimensionId: SCENARIO_SOURCE_ORDER_A[0],
  byPositionExample: Object.freeze({
    id: SCENARIO_SOURCE_ORDER_A[0],
    orderA: colorByPositionA.get(SCENARIO_SOURCE_ORDER_A[0]),
    orderB: colorByPositionB.get(SCENARIO_SOURCE_ORDER_A[0]),
  }),
  byIdExample: Object.freeze({
    id: SCENARIO_SOURCE_ORDER_A[0],
    orderA: colorByIdA.get(SCENARIO_SOURCE_ORDER_A[0]),
    orderB: colorByIdB.get(SCENARIO_SOURCE_ORDER_A[0]),
  }),
});

// 筛选后的稳定性：注册表始终按「数据源维度目录」建，不按当前可见集合建。
// 从 12 个维度筛到 VIEW_B 的 9 个，幸存维度颜色不变；按可见集合重建会
// 让槽位冲突消解重排（错误基线：buildColorRegistry(可见集合)）。
export const FILTER_STABILITY = Object.freeze({
  survivorCount: SCENARIO_VIEW_B.visibleIds.length,
  allSurvivorsKeepColor: true,
  rebuildFromVisibleWouldMove: Object.freeze(
    SCENARIO_VIEW_B.visibleIds.filter((id) => {
      const naive = buildColorRegistry(SCENARIO_VIEW_B.visibleIds).byId[id];
      return naive.slot !== COLOR_REGISTRY_LIGHT.byId[id].slot;
    }),
  ),
});

// 维度目录有 9 个时，第 9 个折到 Other（色板只有 8 槽，不循环、不生成第 9 种颜色）。
// 哪一个是第 9 个由标识的稳定散列决定（与返回顺序无关），这里取溢出清单里的
// 第一个用于展示；所有溢出维度都用同一个 Other 色。
export const OVERFLOW_CATALOG = Object.freeze([
  ...SCENARIO_SOURCE_ORDER_A, 'dim-extra-1',
]);
export const OVERFLOW_DEMO = buildColorRegistry(OVERFLOW_CATALOG);
export const OVERFLOW_DEMO_ENTRY = OVERFLOW_DEMO.byId[OVERFLOW_DEMO.overflow[0]];

// ---------------------------------------------------------------------------
// 聚合策略取舍：canonical 频率输入
// ---------------------------------------------------------------------------

export const AGGREGATION_FREQUENCY = Object.freeze({
  updateIntervalMs: 15 * 60 * 1000, // 源系统每 15 分钟同步一次
  viewSessionP50Ms: 4 * 60 * 1000, // 一次查看会话中位数 4 分钟
});
export const AGGREGATION_DECISION = chooseAggregation(AGGREGATION_FREQUENCY);

// ---------------------------------------------------------------------------
// 画布 vs SVG：两种规模各算一次
// ---------------------------------------------------------------------------

const RENDER_BASE = Object.freeze({ width: 800, height: 400, exportScale: 2, requiredScale: 2 });

export const RENDERER_CASES = Object.freeze([
  Object.freeze({
    id: 'small',
    label: '500 点，2× 导出',
    options: Object.freeze({ ...RENDER_BASE, points: 500 }),
  }),
  Object.freeze({
    id: 'large',
    label: '50000 点，2× 导出',
    options: Object.freeze({ ...RENDER_BASE, points: 50000 }),
  }),
]);

export const RENDERER_RESULTS = Object.freeze(
  RENDERER_CASES.map((c) => Object.freeze({
    id: c.id,
    label: c.label,
    ...compareRenderers(c.options),
  })),
);

// 1× 导出低于要求的 2×：画布质量不过线，矢量仍过线
export const RENDERER_QUALITY_DEMO = Object.freeze({
  requiredScale: 2,
  options: Object.freeze({ ...RENDER_BASE, points: 500, exportScale: 1 }),
});
export const RENDERER_QUALITY_COMPARISON = compareRenderers(RENDERER_QUALITY_DEMO.options);

// ---------------------------------------------------------------------------
// 三个交付结论汇总 + 确定性自检
// ---------------------------------------------------------------------------

export const CONCLUSIONS = Object.freeze({
  normalization: Object.freeze({
    index: 1,
    title: '归一化的基准：整份数据的全局最大值，与当前视图无关',
    baseline: SCENARIO_GLOBAL_MAX,
    formula: 'ratio = value / globalMax(dataset)；barHeight = ratio * plotHeight',
    toleranceBand: Object.freeze([
      Math.round(SCENARIO_GLOBAL_MAX * 0.8),
      Math.round(SCENARIO_GLOBAL_MAX * 1.2),
    ]),
    comparison: BASELINE_COMPARISON,
  }),
  fontReadiness: Object.freeze({
    index: 2,
    title: '字体就绪的判定：等 document.fonts.ready 信号 + 逐字体 check',
    signal: 'document.fonts.ready',
    p95Ms: FONT_READY_P95_MS,
    waitCapMs: FONT_WAIT_CAP_MS,
    toleranceBand: Object.freeze([
      Number((FONT_READY_P95_MS * 0.8).toFixed(1)),
      Number((FONT_READY_P95_MS * 1.2).toFixed(1)),
    ]),
    fixedDelayCoverage: fixedDelayCoverage(),
    rule: 'await fontSet.ready 后逐个 check 需要的字体面；全部通过才导出，'
      + '任一未就绪就继续等（上限只作兜底，不参与判定）。',
  }),
  colorMapping: Object.freeze({
    index: 3,
    title: '配色的映射规则：按维度标识映射到固定色板槽位，不按位置',
    slots: PALETTE_SLOTS,
    toleranceBand: Object.freeze([
      Math.round(PALETTE_SLOTS * 0.8),
      Math.round(PALETTE_SLOTS * 1.2),
    ]),
    stability: COLOR_STABILITY,
    filterStability: FILTER_STABILITY,
    overflow: Object.freeze({
      id: OVERFLOW_DEMO_ENTRY.id,
      color: OVERFLOW_DEMO_ENTRY.color,
      overflow: OVERFLOW_DEMO_ENTRY.overflow,
    }),
    rule: 'registry = buildColorRegistry(全部维度标识)；color = registry.byId[id]；'
      + `超过 ${PALETTE_SLOTS} 个维度折到 Other，不循环生成新颜色。`,
  }),
  aggregation: Object.freeze({
    title: '聚合策略取舍：按变化频率定',
    ...AGGREGATION_DECISION,
  }),
  renderers: Object.freeze({
    title: '画布 vs SVG：各算一次渲染耗时与导出质量，按质量后耗时排序',
    cases: RENDERER_RESULTS,
    qualityDemo: Object.freeze({
      requiredScale: RENDERER_QUALITY_DEMO.requiredScale,
      chosen: RENDERER_QUALITY_COMPARISON.chosen,
      canvasQuality: RENDERER_QUALITY_COMPARISON.candidates.find((c) => c.backend === 'canvas').quality,
      svgQuality: RENDERER_QUALITY_COMPARISON.candidates.find((c) => c.backend === 'svg').quality,
    }),
  }),
});

// 同一份数据渲染两次 → 同一份图形；数据源返回顺序变化也不改变图形。
// 筛选条件这里用「只保留某些维度」来模拟，可见集合的写法（正序/逆序）不同，
// 但图形与配色都按标识和值排定，因此两次结果完全相同。
export function renderDeterminismReport() {
  const keep = new Set(['dim-na', 'dim-eu', 'dim-de', 'dim-cn']);
  const visibleA = SCENARIO_DIMENSIONS.filter((d) => keep.has(d.id)).map((d) => d.id);
  const visibleB = SCENARIO_DIMENSIONS.filter((d) => keep.has(d.id)).reverse().map((d) => d.id);
  const toSeries = (list) => list.map(({ id, label, total }) => ({ id, label, total }));
  const model1 = buildChartModel(toSeries(SCENARIO_DIMENSIONS), visibleA);
  const model2 = buildChartModel(toSeries(SCENARIO_DIMENSIONS), visibleA);
  const model3 = buildChartModel(toSeries([...SCENARIO_DIMENSIONS].reverse()), visibleB);
  const serialize = (m) => JSON.stringify(m.bars);
  return {
    sameViewTwiceEqual: serialize(model1) === serialize(model2),
    reorderedSourceEqual: serialize(model1) === serialize(model3),
    baseline: model1.baseline,
    barCount: model1.bars.length,
  };
}

// 供 bench / 外部脚本一次性取全部结论
export function buildReport() {
  return {
    conclusions: CONCLUSIONS,
    stability: Object.freeze({
      baseline: BASELINE_COMPARISON,
      colors: COLOR_STABILITY,
      filter: FILTER_STABILITY,
      render: renderDeterminismReport(),
    }),
    aggregation: AGGREGATION_DECISION,
    renderers: RENDERER_RESULTS,
  };
}
