
// 报表一致性：固定归一化基准、字体就绪判定、按维度标识配色、
// 聚合策略取舍、画布/SVG 渲染方案对照。全部纯函数，无 IO、无随机。

const round = (v, digits = 6) => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};

// ---------------------------------------------------------------------------
// 归一化：柱高 = 该值 / 全局最大值
// ---------------------------------------------------------------------------
// 基准由整个数据集定出，与当前视图无关；视图只决定「画哪些柱子」，
// 不决定「柱子多高」。按可见点最大值归一会让同一根柱子在两个筛选条件下
// 得到不同相对高度（见 scenario.mjs 的对照视图）。

export function globalMax(values) {
  let max = 0;
  for (const v of values) {
    if (Number.isFinite(v) && v > max) max = v;
  }
  return max;
}

export function normalizeValue(value, baseline) {
  if (!Number.isFinite(value) || !Number.isFinite(baseline) || baseline <= 0) return 0;
  return round(value / baseline);
}

// 正确：显式传入全局基准（默认取整份数据的最大值）
export function normalizeSeries(values, baseline = globalMax(values)) {
  return values.map((v) => normalizeValue(v, baseline));
}

// 错误做法（保留作对照）：基准取当前可见点的最大值
export function normalizeByVisibleMax(values) {
  return normalizeSeries(values, globalMax(values));
}

// 像素柱高：比例 × 绘图区高度
export function barHeight(value, baseline, plotHeight) {
  if (!(plotHeight > 0)) return 0;
  return round(normalizeValue(value, baseline) * plotHeight);
}

// ---------------------------------------------------------------------------
// 字体就绪：等 document.fonts.ready 信号，再逐字体校验；不用固定延时
// ---------------------------------------------------------------------------
// fontSet 只需实现浏览器的两个接口：`ready`（Promise）与
// `check(font)`（布尔）。导出前必须确认「需要的每个字体都已就绪」，
// 否则离屏画布拿到的是回退字形，图片里的字会变成方框。

export async function waitForFonts(fontSet, faces) {
  if (!fontSet || !fontSet.ready || typeof fontSet.ready.then !== 'function') {
    throw new TypeError('waitForFonts: fontSet 需要 ready Promise');
  }
  if (!Array.isArray(faces) || faces.length === 0) {
    throw new TypeError('waitForFonts: faces 不能为空');
  }
  await fontSet.ready;
  const missing = faces.filter((face) => !fontSet.check(face));
  return {
    ready: missing.length === 0,
    missing,
    facesChecked: faces.length,
    source: 'document.fonts.ready',
  };
}

// 最近秩分位：样本少时也返回样本里真实存在的值
export function percentileNearestRank(samples, p) {
  if (!samples.length) return null;
  if (!(p >= 0 && p <= 100)) throw new RangeError('p');
  const sorted = [...samples].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

export function fontReadyP95(samples) {
  return percentileNearestRank(samples, 95);
}

// 安全上限：只是兜底，不改变「有信号才导出」的判定
export function fontWaitCap(samples, factor = 2) {
  const p95 = fontReadyP95(samples);
  if (p95 == null) return null;
  return round(p95 * factor, 0);
}

// ---------------------------------------------------------------------------
// 配色：按维度标识映射到固定色板槽位，绝不按返回顺序/位置
// ---------------------------------------------------------------------------
// 色板是 dataviz 技能的默认分类色板，已用校验脚本在浅/深两种背景上验证：
// 固定顺序、8 槽、相邻 CVD ΔE ≥ 8、正常视觉 ΔE ≥ 15。超过 8 个维度
// 折到「Other」而不是循环取色。

export const PALETTE_LIGHT = Object.freeze([
  '#2a78d6', '#eb6834', '#1baf7a', '#eda100',
  '#e87ba4', '#008300', '#6250d6', '#e34948',
]);

export const PALETTE_DARK = Object.freeze([
  '#3987e5', '#d95926', '#199e70', '#c98500',
  '#d55181', '#008300', '#9085e9', '#e66767',
]);

export const OTHER_COLOR = Object.freeze({ light: '#898781', dark: '#898781' });

// 结论 3 的数字：固定色板槽位数（不循环、不生成第 9 种颜色）
export const PALETTE_SLOTS = PALETTE_LIGHT.length;

// FNV-1a 32 位：同一字符串永远得到同一槽位起点
export function stableHash(id) {
  let h = 0x811c9dc5;
  const s = String(id);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = (h * 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function slotForId(id, slots = PALETTE_SLOTS) {
  if (!(slots > 0)) throw new RangeError('slots');
  return stableHash(id) % slots;
}

// 从「全部已知维度标识」建一次注册表，而不是从当前视图建。
// 这个集合是数据源的维度目录（同一份数据、不同时段只是顺序不同，
// 目录本身不变），所以槽位在刷新、筛选之间都稳定。
// ids 先按码点排序，冲突用线性探测；同一维度目录无论来源顺序如何，
// 分配结果完全相同。
export function buildColorRegistry(ids, { mode = 'light', slots = PALETTE_SLOTS } = {}) {
  if (mode !== 'light' && mode !== 'dark') throw new RangeError('mode');
  const palette = mode === 'dark' ? PALETTE_DARK : PALETTE_LIGHT;
  if (!(slots > 0)) throw new RangeError('slots');
  if (slots > palette.length) throw new RangeError(`slots 最多 ${palette.length}`);
  const unique = [...new Set(ids.map(String))].sort();
  const used = new Set();
  const assignments = [];
  const overflow = [];
  const byId = Object.create(null);
  for (const id of unique) {
    let slot = slotForId(id, slots);
    let probes = 0;
    while (used.has(slot) && probes < slots) {
      slot = (slot + 1) % slots;
      probes++;
    }
    if (used.has(slot)) {
      overflow.push(id);
      byId[id] = {
        id,
        slot: null,
        color: OTHER_COLOR[mode],
        overflow: true,
        probes,
        rank: unique.length,
      };
      continue;
    }
    used.add(slot);
    const entry = {
      id,
      slot,
      color: palette[slot],
      overflow: false,
      probes,
      rank: assignments.length,
    };
    byId[id] = entry;
    assignments.push(entry);
  }
  const frozenAssignments = Object.freeze(assignments.map((a) => Object.freeze(a)));
  const frozenById = Object.freeze(byId);
  return Object.freeze({
    mode,
    slots,
    palette,
    byId: frozenById,
    assignments: frozenAssignments,
    overflow: Object.freeze([...overflow]),
    otherColor: OTHER_COLOR[mode],
  });
}

export function colorForDimension(registry, id) {
  const hit = registry.byId[String(id)];
  return hit ? hit.color : registry.otherColor;
}

// ---------------------------------------------------------------------------
// 实时算 vs 预聚合：按数据变化频率与一次查看会话的长度定
// ---------------------------------------------------------------------------
// 若数据变化间隔比一次查看会话还短，预聚合的缓存还没被第二次查看复用
// 就已过期，只剩过期风险；此时实时算。变化间隔不短于会话长度时，
// 预聚合才有命中，TTL 直接取变化间隔（最多过期一个间隔）。

export function chooseAggregation({ updateIntervalMs, viewSessionP50Ms }) {
  if (!(updateIntervalMs > 0) || !(viewSessionP50Ms > 0)) {
    throw new RangeError('updateIntervalMs / viewSessionP50Ms 必须为正');
  }
  if (updateIntervalMs < viewSessionP50Ms) {
    return {
      mode: 'realtime',
      ttlMs: 0,
      updateIntervalMs,
      viewSessionP50Ms,
      reason: '变化间隔短于一次查看会话，预聚合来不及复用就会过期',
    };
  }
  return {
    mode: 'precomputed',
    ttlMs: updateIntervalMs,
    updateIntervalMs,
    viewSessionP50Ms,
    reason: '变化间隔不短于一次查看会话，按变化间隔缓存，最多过期一个间隔',
  };
}

// 维度汇总：同一份行数据多次汇总结果相同（按标识分组、与行序无关）
export function aggregateByDimension(rows) {
  const totals = new Map();
  for (const row of rows) {
    if (!Number.isFinite(row?.value)) continue;
    totals.set(row.dimension, (totals.get(row.dimension) ?? 0) + row.value);
  }
  return Object.freeze([...totals.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([dimension, value]) => Object.freeze({ dimension, value: round(value) })));
}

// ---------------------------------------------------------------------------
// 画布 vs SVG：各算一次渲染耗时与导出质量，按两项排序选一个
// ---------------------------------------------------------------------------
// 渲染/导出成本模型（毫秒）。导出的位图按目标分辨率重画，
// 所以画布的导出质量取决于导出倍率是否达到要求；SVG 的导出与分辨率无关。
export const CANVAS_COST = Object.freeze({
  renderBaseMs: 2,
  renderPerPointMs: 0.00015,
  exportBaseMs: 10,
  exportPerMegapixelMs: 12,
 });

export const SVG_COST = Object.freeze({
  renderBaseMs: 4,
  renderPerPointMs: 0.0015,
  exportBaseMs: 3,
  exportPerPointMs: 0.0002,
});

export function canvasExportQuality({ exportScale = 1, requiredScale = 2 } = {}) {
  if (!(requiredScale > 0)) throw new RangeError('requiredScale');
  return round(Math.min(1, Math.max(0, exportScale / requiredScale)));
}

export function estimateCanvas({
  points, width, height, exportScale = 1, requiredScale = 2,
} = {}) {
  if (!(points >= 0) || !(width > 0) || !(height > 0)) throw new RangeError('尺寸/点数非法');
  const renderMs = CANVAS_COST.renderBaseMs + CANVAS_COST.renderPerPointMs * points;
  const megapixels = (width * exportScale * height * exportScale) / 1e6;
  const exportMs = CANVAS_COST.exportBaseMs + CANVAS_COST.exportPerMegapixelMs * megapixels;
  return Object.freeze({
    backend: 'canvas',
    points,
    renderMs: round(renderMs),
    exportMs: round(exportMs),
    totalMs: round(renderMs + exportMs),
    exportScale,
    requiredScale,
    quality: canvasExportQuality({ exportScale, requiredScale }),
  });
}

export function estimateSvg({ points, exportScale = 1, requiredScale = 2 } = {}) {
  if (!(points >= 0)) throw new RangeError('points 非法');
  const renderMs = SVG_COST.renderBaseMs + SVG_COST.renderPerPointMs * points;
  const exportMs = SVG_COST.exportBaseMs + SVG_COST.exportPerPointMs * points;
  return Object.freeze({
    backend: 'svg',
    points,
    renderMs: round(renderMs),
    exportMs: round(exportMs),
    totalMs: round(renderMs + exportMs),
    exportScale,
    requiredScale,
    quality: 1, // 矢量与分辨率无关
  });
}

// 排序：导出质量先过线（正确性），同等质量再比总耗时（性能）
export function compareRenderers(options = {}) {
  const candidates = [estimateCanvas(options), estimateSvg(options)];
  const ranked = [...candidates].sort((a, b) => (
    b.quality - a.quality
    || a.totalMs - b.totalMs
    || (a.backend < b.backend ? -1 : 1)
  ));
  return Object.freeze({
    candidates: Object.freeze(candidates),
    ranked: Object.freeze(ranked),
    chosen: ranked[0].backend,
  });
}

// ---------------------------------------------------------------------------
// 统一出图：同一份数据 + 同一视图，任意次渲染得到相同结果
// ---------------------------------------------------------------------------
// registry 默认按「全部维度」建，而不是按可见维度；baseline 默认取全局最大。
export function buildChartModel(series, visibleIds, {
  mode = 'light',
  baseline = globalMax(series.map((s) => s.total)),
  registry = buildColorRegistry(series.map((s) => s.id), { mode }),
} = {}) {
  if (!(baseline > 0)) throw new RangeError('baseline 必须为正');
  const visible = visibleIds == null ? new Set(series.map((s) => s.id)) : new Set(visibleIds);
  const bars = series
    .filter((s) => visible.has(s.id))
    .map((s) => ({
      id: s.id,
      label: s.label,
      value: s.total,
      ratio: normalizeValue(s.total, baseline),
      heightPx: barHeight(s.total, baseline, 280),
      color: colorForDimension(registry, s.id),
    }))
    // 图形与数据源返回顺序无关：按值降序、同值按标识升序排定
    .sort((a, b) => b.value - a.value || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return Object.freeze({
    mode,
    baseline,
    slots: registry.slots,
    bars: Object.freeze(bars.map((b) => Object.freeze(b))),
  });
}
