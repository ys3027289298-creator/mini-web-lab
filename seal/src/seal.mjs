// seal —— 电子合同盖章域
// 覆盖任务里的六件事：
//   1. 三种合同模板的关键区域（金额 / 签章栏 / 日期）坐标与「并集之外可盖」的推荐位算法；
//   2. 拖动放置保留自由，印章矩形与任一关键区相交即告警；
//   3. 骑缝章按页竖直切分、两半落在两页边缘、纵向偏移一致，
//      纵向偏移由装订线（取决于打印端协商后的边距）定出，边距「先用最小边距，不够再缩」；
//   4. 印章 PNG 的透明通道在打印端被当成白色导致白框：白色抠透明 / 按背景色合成 / 专色版；
//   5. 盖章后文档结构不可变：文档哈希验签、结构改动必须重盖，按页面内容哈希只重盖受影响页；
//   6. 两个审批人并发盖章：按页加锁，锁粒度=页，持有时间=一次盖章耗时。
// 另含两条路线（按模板推荐 vs 强制固定位）在「用户灵活度 / 出错率」两指标上的确定性对照。
// 纯逻辑无外部依赖，同一输入两次计算结果必须完全一致。

// 文档哈希/验签使用 Node 运行时内置的 SHA-256（盖章验签发生在服务端/打印端，零外部依赖）；
// 几何、推荐、切分、合成、锁与策略模拟全部是不依赖 Node API 的纯函数。
import { createHash } from 'node:crypto';

// ============================ 基础放置（原有 API，行为保持不变） ============================

export function place(seal, page, { margin = 20 } = {}) {
  const w = page.width - margin * 2;
  const h = page.height - margin * 2;
  if (seal.width > w || seal.height > h) return { ok: false, reason: 'too_large' };
  return {
    ok: true,
    x: Math.min(Math.max(seal.x, margin), page.width - margin - seal.width),
    y: Math.min(Math.max(seal.y, margin), page.height - margin - seal.height),
  };
}

// 骑缝：跨两页的章要各压一半，两半合起来才完整（基础版，保留旧测试契约）
export function acrossPages(seal, { pages = 2 } = {}) {
  if (pages < 2) return { ok: false, reason: 'need_two_pages' };
  const half = seal.width / 2;
  return {
    ok: true,
    parts: [
      { page: 1, x: seal.x + half, y: seal.y, width: half, offsetX: -half },
      { page: 2, x: 0, y: seal.y, width: half, offsetX: 0 },
    ],
  };
}

// 重叠：多个章之间要保持距离，否则看不清（中心距 + 间隙判定）
export function overlap(a, b, { minGap = 4 } = {}) {
  const dx = Math.abs((a.x + a.width / 2) - (b.x + b.width / 2));
  const dy = Math.abs((a.y + a.height / 2) - (b.y + b.height / 2));
  const needX = (a.width + b.width) / 2 + minGap;
  const needY = (a.height + b.height) / 2 + minGap;
  return { overlapped: dx < needX && dy < needY, dx, dy };
}

// 层级：章要压住正文但不能压住关键信息（比如金额）
export function layer(seal, protectedAreas = []) {
  const hits = protectedAreas.filter((p) => overlap(seal, p).overlapped);
  return { ok: hits.length === 0, conflicts: hits.length };
}

// ============================ 矩形几何 ============================

export const round2 = (n) => Math.round(n * 100) / 100;
export const round3 = (n) => Math.round(n * 1000) / 1000;
export const round4 = (n) => Math.round(n * 10000) / 10000;
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// 标准 AABB 相交：只有正面积重叠才算相交；边贴边（共享一条边）不算
export function rectsIntersect(a, b) {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

// 相交面积（用于误差度量）
export function intersectionArea(a, b) {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

// 两矩形之间的最小间距：轴向重叠时是单边间隙，角对角时是欧氏距离；相交/相接为 0
export function rectGap(a, b) {
  const dx = Math.max(b.x - (a.x + a.width), a.x - (b.x + b.width), 0);
  const dy = Math.max(b.y - (a.y + a.height), a.y - (b.y + b.height), 0);
  return dx === 0 && dy === 0 ? 0 : Math.hypot(dx, dy);
}

export function inflateRect(r, pad) {
  return { x: r.x - pad, y: r.y - pad, width: r.width + pad * 2, height: r.height + pad * 2 };
}

export function boundingRect(a, b) {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
}

// 把一组矩形合并成互不相交的并集矩形列表（迭代合并正面积相交者）
export function unionRects(rects) {
  const rs = rects
    .filter((r) => r && r.width > 0 && r.height > 0)
    .map((r) => ({ x: r.x, y: r.y, width: r.width, height: r.height }));
  let merged = true;
  while (merged) {
    merged = false;
    outer: for (let i = 0; i < rs.length; i += 1) {
      for (let j = i + 1; j < rs.length; j += 1) {
        if (rectsIntersect(rs[i], rs[j])) {
          rs[i] = boundingRect(rs[i], rs[j]);
          rs.splice(j, 1);
          merged = true;
          break outer;
        }
      }
    }
  }
  return rs;
}

function normalizeSealSize(seal) {
  if (!seal) return { width: 100, height: 100 };
  const width = Number(seal.width) || 0;
  const height = Number(seal.height) || 0;
  return { width, height };
}

// ============================ 三种合同模板与关键区域 ============================

// 关键区域的三类法定/业务信息：金额、签章栏、日期。三者并集之外才是可盖区。
export const REGION_KINDS = Object.freeze({
  AMOUNT: 'amount',
  SIGNATURE: 'signature',
  DATE: 'date',
});

// 统一的误差预算：推荐位算法、骑缝切分、盖章后不可变三者的误差都不得超过两成
export const SEAL_METRICS = Object.freeze({
  tolerance: 0.2,
  recommendation: 'template-region-grid-v1',
  crossSplit: 'vertical-half-registered-v1',
  immutability: 'sha256-canonical-v1',
  doubleSealDeterministic: true,
});

const PAGE_600x800 = Object.freeze({ width: 600, height: 800 });

// 三种模板关键信息坐标（单位与页面坐标一致，原点左上，y 向下）。
// 模板二（bottom_right_amount）正是事故模板：金额格在右下方，
// 用户按习惯把章拖到右下角（habit）就会压住金额。
export const TEMPLATES = Object.freeze({
  // 模板一：顶部表格里放金额；签章栏在左下；日期在右下
  top_table: Object.freeze({
    id: 'top_table',
    name: '顶部表格型模板（模板一）',
    page: PAGE_600x800,
    regions: Object.freeze({
      amount: Object.freeze({ id: 'amount', kind: 'amount', label: '金额', x: 350, y: 80, width: 210, height: 64 }),
      signature: Object.freeze({ id: 'signature', kind: 'signature', label: '签章栏', x: 60, y: 668, width: 250, height: 96 }),
      date: Object.freeze({ id: 'date', kind: 'date', label: '日期', x: 360, y: 700, width: 180, height: 44 }),
    }),
    // 用户习惯落点：右下角标准位
    habit: Object.freeze({ x: 460, y: 660, width: 100, height: 100 }),
  }),
  // 模板二：金额就在右下方表格里（事故模板）
  bottom_right_amount: Object.freeze({
    id: 'bottom_right_amount',
    name: '右下金额型模板（模板二）',
    page: PAGE_600x800,
    regions: Object.freeze({
      amount: Object.freeze({ id: 'amount', kind: 'amount', label: '金额', x: 372, y: 648, width: 188, height: 60 }),
      signature: Object.freeze({ id: 'signature', kind: 'signature', label: '签章栏', x: 56, y: 660, width: 260, height: 100 }),
      date: Object.freeze({ id: 'date', kind: 'date', label: '日期', x: 372, y: 724, width: 188, height: 40 }),
    }),
    habit: Object.freeze({ x: 460, y: 660, width: 100, height: 100 }),
  }),
  // 模板三：金额在中部通栏表格；签章栏左下；日期右下
  middle_table: Object.freeze({
    id: 'middle_table',
    name: '中部表格型模板（模板三）',
    page: PAGE_600x800,
    regions: Object.freeze({
      amount: Object.freeze({ id: 'amount', kind: 'amount', label: '金额', x: 120, y: 300, width: 360, height: 70 }),
      signature: Object.freeze({ id: 'signature', kind: 'signature', label: '签章栏', x: 60, y: 670, width: 240, height: 90 }),
      date: Object.freeze({ id: 'date', kind: 'date', label: '日期', x: 380, y: 700, width: 180, height: 44 }),
    }),
    habit: Object.freeze({ x: 460, y: 660, width: 100, height: 100 }),
  }),
});

// 产品里「强制固定位」路线所用的统一固定盖章位：右下角习惯位
export const FIXED_ANCHOR = Object.freeze({ x: 460, y: 660, width: 100, height: 100 });

// 接受模板 id 字符串、模板对象或自定义布局 { page, regions }，统一成布局对象
export function getTemplate(input) {
  if (input == null) return TEMPLATES.top_table;
  if (typeof input === 'string') {
    const byId = TEMPLATES[input];
    if (byId) return byId;
    const byName = Object.values(TEMPLATES).find((t) => t.id === input || t.name === input);
    if (byName) return byName;
    throw new Error(`未知合同模板: ${input}`);
  }
  if (input.regions) {
    return {
      id: input.id ?? 'custom',
      name: input.name ?? '自定义模板',
      page: input.page ?? PAGE_600x800,
      regions: normalizeRegions(input.regions),
      custom: true,
    };
  }
  return input;
}

function normalizeRegions(regions) {
  const kinds = ['amount', 'signature', 'date'];
  if (Array.isArray(regions)) {
    return regions.map((r, i) => ({
      id: r.id ?? r.kind ?? `region-${i}`,
      kind: r.kind ?? kinds[i] ?? `region-${i}`,
      label: r.label ?? r.kind ?? `关键区${i + 1}`,
      x: r.x, y: r.y, width: r.width, height: r.height,
    }));
  }
  const out = {};
  for (const kind of kinds) {
    const r = regions[kind];
    if (r) out[kind] = { id: r.id ?? kind, kind, label: r.label ?? kind, ...r };
  }
  // 允许额外自定义关键区
  for (const [key, r] of Object.entries(regions)) {
    if (!kinds.includes(key) && r && typeof r === 'object') {
      out[r.id ?? key] = { id: r.id ?? key, kind: r.kind ?? key, label: r.label ?? key, ...r };
    }
  }
  return out;
}

// 展开成关键区数组（带 kind/id/label 与矩形坐标）
export function keyRegionList(layout) {
  const t = getTemplate(layout);
  return Object.values(t.regions).map((r, i) => ({
    id: r.id ?? r.kind ?? `region-${i}`,
    kind: r.kind ?? ['amount', 'signature', 'date'][i] ?? `region-${i}`,
    label: r.label ?? r.kind ?? `关键区${i + 1}`,
    x: r.x, y: r.y, width: r.width, height: r.height,
  }));
}

// 关键区域并集（合并后矩形列表）
export function forbiddenUnion(layout) {
  return unionRects(keyRegionList(layout));
}

// ============================ 推荐位算法 ============================
//
// 思路：可盖区 = 页面安全框 − 关键区并集。
// 在「网格采样点 + 每个关键区四边的邻接锚点 + 常规角点」构成的候选集里，
// 筛掉与任一关键区（外加 clearance 安全间距）相交的候选，
// 再按「离签章栏最近（章应落在签章栏附近）为主，靠下、靠右的习惯偏好为辅」打分，
// 分数相同按 y、x、候选顺序确定，保证确定性可重放。

export function collectSealCandidates(layout, seal, { margin = 24, step = 8, clearance = 4 } = {}) {
  const t = getTemplate(layout);
  const regions = keyRegionList(t);
  const { width: sw, height: sh } = seal;
  const { width: pw, height: ph } = t.page;
  const minX = margin;
  const maxX = pw - margin - sw;
  const minY = margin;
  const maxY = ph - margin - sh;
  if (sw <= 0 || sh <= 0 || sw > pw - margin * 2 || sh > ph - margin * 2) return [];

  const anchors = new Map();
  const add = (rx, ry) => {
    if (!Number.isFinite(rx) || !Number.isFinite(ry)) return;
    const x = round2(clamp(rx, minX, maxX));
    const y = round2(clamp(ry, minY, maxY));
    const key = `${x}|${y}`;
    if (!anchors.has(key)) anchors.set(key, { x, y, width: sw, height: sh });
  };

  // 1) 规则网格
  for (let x = minX; x <= maxX + 1e-9; x += step) {
    for (let y = minY; y <= maxY + 1e-9; y += step) add(x, y);
  }
  // 2) 关键区四边邻接锚点（推荐位通常就在签章栏/金额栏旁边）
  for (const r of regions) {
    add(r.x - sw - clearance, r.y);
    add(r.x - sw - clearance, r.y + r.height - sh);
    add(r.x - sw - clearance, r.y + (r.height - sh) / 2);
    add(r.x + r.width + clearance, r.y);
    add(r.x + r.width + clearance, r.y + r.height - sh);
    add(r.x + r.width + clearance, r.y + (r.height - sh) / 2);
    add(r.x, r.y - sh - clearance);
    add(r.x + r.width - sw, r.y - sh - clearance);
    add(r.x + (r.width - sw) / 2, r.y - sh - clearance);
    add(r.x, r.y + r.height + clearance);
    add(r.x + r.width - sw, r.y + r.height + clearance);
    add(r.x + (r.width - sw) / 2, r.y + r.height + clearance);
  }
  // 3) 常规角点与四边中点
  add(minX, minY); add(maxX, minY); add(minX, maxY); add(maxX, maxY);
  add((pw - sw) / 2, minY); add((pw - sw) / 2, maxY);
  add(minX, (ph - sh) / 2); add(maxX, (ph - sh) / 2);

  const feasible = [];
  for (const c of anchors.values()) {
    const probe = clearance > 0 ? inflateRect(c, clearance) : c;
    if (regions.some((r) => rectsIntersect(probe, r))) continue;
    feasible.push(c);
  }
  return feasible;
}

function scoreCandidate(c, t, regions, weights) {
  const sig = regions.find((r) => r.kind === REGION_KINDS.SIGNATURE) ?? regions[0];
  const wSig = weights.signature ?? 1;
  const wBottom = weights.bottom ?? 0.12;
  const wRight = weights.right ?? 0.04;
  const dSig = rectGap(c, sig);
  const bottomDist = t.page.height - (c.y + c.height);
  const rightDist = t.page.width - (c.x + c.width);
  // 归一化到 ~0..100 量纲后加权
  return round3(
    wSig * dSig +
    wBottom * (bottomDist / t.page.height) * 100 +
    wRight * (rightDist / t.page.width) * 100,
  );
}

// 计算推荐盖章位。template 可为模板 id / 模板对象 / 自定义布局；seal 为 {width,height} 或完整矩形。
export function recommendPosition(template, sealInput = { width: 100, height: 100 }, opts = {}) {
  const t = getTemplate(template);
  const seal = normalizeSealSize(sealInput);
  const { margin = 24, step = 8, clearance = 4, maxAlternatives = 5, weights = {} } = opts;
  if (seal.width <= 0 || seal.height <= 0) return { ok: false, reason: 'invalid_seal', templateId: t.id };
  if (seal.width > t.page.width - margin * 2 || seal.height > t.page.height - margin * 2) {
    return { ok: false, reason: 'seal_too_large', templateId: t.id, page: t.page, seal };
  }
  const regions = keyRegionList(t);
  const candidates = collectSealCandidates(t, seal, { margin, step, clearance });
  if (candidates.length === 0) {
    return { ok: false, reason: 'no_feasible_position', templateId: t.id, templateName: t.name };
  }
  const scored = candidates.map((c) => ({ ...c, score: scoreCandidate(c, t, regions, weights) }));
  scored.sort((a, b) => a.score - b.score || a.y - b.y || a.x - b.x);
  const best = scored[0];
  return {
    ok: true,
    algorithm: SEAL_METRICS.recommendation,
    templateId: t.id,
    templateName: t.name,
    position: { x: best.x, y: best.y, width: seal.width, height: seal.height },
    score: best.score,
    clearance,
    searched: candidates.length,
    feasibleCount: scored.length,
    avoidedKinds: regions.map((r) => r.kind),
    alternatives: scored
      .slice(1, 1 + maxAlternatives)
      .map(({ x, y, width, height, score }) => ({ x, y, width, height, score })),
  };
}

// 别名：语义化命名
export const recommendSealPosition = recommendPosition;
export const recommendSeal = recommendPosition;

// 最近的安全位（用户被告警后手动调整 / 模拟用户修正时用）
export function nearestSafePosition(template, sealInput, fromPoint, opts = {}) {
  const t = getTemplate(template);
  const seal = normalizeSealSize(sealInput);
  const candidates = collectSealCandidates(t, seal, opts);
  if (candidates.length === 0) return null;
  const px = fromPoint?.x ?? (t.page.width - seal.width) / 2;
  const py = fromPoint?.y ?? (t.page.height - seal.height) / 2;
  let best = null;
  let bestD = Infinity;
  for (const c of candidates) {
    const cx = c.x + c.width / 2;
    const cy = c.y + c.height / 2;
    const d = (cx - px) ** 2 + (cy - py) ** 2;
    if (d < bestD) { bestD = d; best = c; }
  }
  return { ...best };
}

// 告警判定：印章矩形与任一关键区域正面积相交即触发（默认不含额外间隙，严格按需求定义）
export function checkSealWarning(sealRect, templateInput, { clearance = 0 } = {}) {
  const t = getTemplate(templateInput);
  const rect = { x: sealRect.x, y: sealRect.y, width: sealRect.width, height: sealRect.height };
  const probe = clearance > 0 ? inflateRect(rect, clearance) : rect;
  const hits = keyRegionList(t)
    .filter((r) => rectsIntersect(probe, r))
    .map((r) => ({
      kind: r.kind,
      id: r.id,
      label: r.label,
      region: { x: r.x, y: r.y, width: r.width, height: r.height },
      overlapArea: intersectionArea(rect, r),
    }));
  return {
    warning: hits.length > 0,
    count: hits.length,
    hits,
    trigger: 'seal_rect_intersects_any_key_region',
  };
}

// 一次拖放的完整编排：先夹回页面安全框，再判定告警，同时给出模板推荐位。
// 注意：告警不阻止放置——用户仍可拖到关键区，只做提示（产品决策）。
export function handleDragDrop(sealRect, templateInput, opts = {}) {
  const t = getTemplate(templateInput);
  const page = opts.page ?? t.page;
  const placed = place(sealRect, page, { margin: opts.margin ?? 20 });
  if (!placed.ok) return { ok: false, reason: placed.reason, templateId: t.id };
  const rect = { x: placed.x, y: placed.y, width: sealRect.width, height: sealRect.height };
  const warning = checkSealWarning(rect, t, opts);
  const recommendation = recommendPosition(t, { width: rect.width, height: rect.height }, opts.recommend ?? {});
  return {
    ok: true,
    templateId: t.id,
    position: rect,
    warning: warning.warning,
    hits: warning.hits,
    recommendation: recommendation.ok ? recommendation.position : null,
    recommendationResult: recommendation,
  };
}

// ============================ 路线对照：灵活度 vs 出错率 ============================

// 确定性伪随机（mulberry32），模拟结果可重放；不依赖 Math.random / Date
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const STRATEGY_IDS = Object.freeze({
  WARNING_ONLY: 'warning_only', // 反例：只警告不推荐
  TEMPLATE_RECOMMEND: 'template_recommend', // 选中路线：按模板推荐 + 仍可拖 + 越界警告
  FIXED_POSITION: 'fixed_position', // 对照路线：强制固定位置
});

export const SIM_DEFAULTS = Object.freeze({
  samplesPerTemplate: 48,
  seed: 20261207,
  sealWidth: 100,
  sealHeight: 100,
  margin: 20,
  habitInset: 40, // 习惯位离页面安全框右下角的内缩
  jitter: 46, // 用户拖拽抖动幅度（半幅）
  warnFixRate: 0.25, // 被警告后真正挪开的比例（叙事：多数人随手拖回去）
  adoptRate: 0.82, // 推荐位被采纳的比例
  fixedAnchor: { ...FIXED_ANCHOR },
});

// 生成一批「按习惯拖到右下角」的确定性落点
export function generateHabitSamples(templateInput, count, rng, cfg = SIM_DEFAULTS) {
  const t = getTemplate(templateInput);
  const { width: pw, height: ph } = t.page;
  const sw = cfg.sealWidth;
  const sh = cfg.sealHeight;
  const anchorX = pw - cfg.margin - cfg.habitInset - sw;
  const anchorY = ph - cfg.margin - cfg.habitInset - sh;
  const samples = [];
  for (let i = 0; i < count; i += 1) {
    const raw = { x: anchorX + (rng() * 2 - 1) * cfg.jitter, y: anchorY + (rng() * 2 - 1) * cfg.jitter, width: sw, height: sh };
    const p = place(raw, t.page, { margin: cfg.margin });
    samples.push({ x: p.x, y: p.y, width: sw, height: sh, sample: i });
  }
  return samples;
}

// 单条路线的模拟：对三种模板各跑一批习惯落点，统计最终出错率（最终章矩形压到关键区的比例）
export function simulateStrategy(strategyId, options = {}) {
  const cfg = { ...SIM_DEFAULTS, ...options };
  const templates = options.templates ?? Object.values(TEMPLATES);
  const seal = { width: cfg.sealWidth, height: cfg.sealHeight };
  const perTemplate = [];
  let total = 0;
  let errors = 0;
  let warned = 0;
  let adopted = 0;
  let warnFixed = 0;

  for (let ti = 0; ti < templates.length; ti += 1) {
    const t = getTemplate(templates[ti]);
    const rng = mulberry32(cfg.seed + ti * 7919);
    const samples = generateHabitSamples(t, cfg.samplesPerTemplate, rng, cfg);
    const rec = recommendPosition(t, seal, { margin: cfg.margin + 4, clearance: 4 });
    let tErrors = 0;

    for (const s of samples) {
      total += 1;
      const habitHit = checkSealWarning(s, t).warning;
      let final = s;
      let outcome = 'habit';

      if (strategyId === STRATEGY_IDS.FIXED_POSITION) {
        final = { ...cfg.fixedAnchor, width: seal.width, height: seal.height };
        outcome = 'fixed';
      } else if (strategyId === STRATEGY_IDS.TEMPLATE_RECOMMEND) {
        if (rec.ok && rng() < cfg.adoptRate) {
          final = rec.position;
          outcome = 'recommended';
          adopted += 1;
        } else if (habitHit) {
          warned += 1;
          if (rng() < cfg.warnFixRate) {
            const nf = nearestSafePosition(t, seal, { x: s.x + s.width / 2, y: s.y + s.height / 2 }, { margin: cfg.margin + 4 });
            if (nf) { final = nf; outcome = 'warn_fixed'; warnFixed += 1; }
          }
        }
      } else if (strategyId === STRATEGY_IDS.WARNING_ONLY) {
        if (habitHit) {
          warned += 1;
          if (rng() < cfg.warnFixRate) {
            const nf = nearestSafePosition(t, seal, { x: s.x + s.width / 2, y: s.y + s.height / 2 }, { margin: cfg.margin + 4 });
            if (nf) { final = nf; outcome = 'warn_fixed'; warnFixed += 1; }
          }
        }
      }

      if (checkSealWarning(final, t).warning) {
        errors += 1;
        tErrors += 1;
      }
    }

    perTemplate.push({
      templateId: t.id,
      templateName: t.name,
      samples: cfg.samplesPerTemplate,
      errors: tErrors,
      errorRate: round4(tErrors / cfg.samplesPerTemplate),
    });
  }

  // 灵活度是结构自由度：推荐与只警告都不锁坐标（用户始终能拖），固定位路线坐标写死为 0
  const flexibility = strategyId === STRATEGY_IDS.FIXED_POSITION ? 0 : 1;
  return {
    strategy: strategyId,
    flexibility,
    adjustable: strategyId !== STRATEGY_IDS.FIXED_POSITION,
    total,
    errors,
    errorRate: round4(errors / total),
    warned,
    adopted,
    warnFixed,
    perTemplate,
    assumptions: {
      samplesPerTemplate: cfg.samplesPerTemplate,
      seed: cfg.seed,
      warnFixRate: cfg.warnFixRate,
      adoptRate: cfg.adoptRate,
    },
  };
}

// 两条主路线（模板推荐 vs 强制固定位）各算一次灵活度与出错率，并把反例（只警告）一并列出。
// 决策规则：两指标上占优（灵活度更高且出错率更低）即无歧义胜出；
// 否则用加权分 score = flexibility*wFlex + (1-errorRate)*wErr，权重默认出错更重。
export function compareSealStrategies(options = {}) {
  const weights = { flexibility: options.weights?.flexibility ?? 0.4, error: options.weights?.error ?? 0.6 };
  const order = [STRATEGY_IDS.WARNING_ONLY, STRATEGY_IDS.TEMPLATE_RECOMMEND, STRATEGY_IDS.FIXED_POSITION];
  const simulated = order.map((id) => simulateStrategy(id, options));
  const ranked = simulated
    .map((s) => ({
      ...s,
      score: round3(s.flexibility * weights.flexibility + (1 - s.errorRate) * weights.error),
    }))
    .sort((a, b) => b.score - a.score || a.strategy.localeCompare(b.strategy));

  const rec = simulated.find((s) => s.strategy === STRATEGY_IDS.TEMPLATE_RECOMMEND);
  const fixed = simulated.find((s) => s.strategy === STRATEGY_IDS.FIXED_POSITION);
  const warnOnly = simulated.find((s) => s.strategy === STRATEGY_IDS.WARNING_ONLY);
  const dominates =
    rec.flexibility >= fixed.flexibility &&
    rec.errorRate <= fixed.errorRate &&
    (rec.flexibility > fixed.flexibility || rec.errorRate < fixed.errorRate);
  const relativeReductionVsWarning = warnOnly.errorRate > 0
    ? round4((warnOnly.errorRate - rec.errorRate) / warnOnly.errorRate)
    : 0;

  return {
    tolerance: SEAL_METRICS.tolerance,
    weights,
    ranked: ranked.map(({ strategy, flexibility, errorRate, score, adjustable }) => ({ strategy, flexibility, errorRate, score, adjustable })),
    winner: ranked[0].strategy,
    chosen: STRATEGY_IDS.TEMPLATE_RECOMMEND,
    recommendationDominatesFixed: dominates,
    pair: { recommend: rec, fixed },
    warningOnlyCounterexample: warnOnly,
    returnRateReductionVsWarning: relativeReductionVsWarning,
    decision: dominates
      ? 'template_recommend 在灵活度与出错率两个指标上同时优于强制固定位，选按模板推荐（保留拖拽与告警）'
      : '两路线各有得失，按加权分选择',
  };
}

// ============================ 骑缝章：边距协商 + 装订线纵向偏移 + 按页切分 ============================

// 切分布局是否放得下：scale 后的整章宽高；每半宽 hw=w/2 落在页边距盒内
export function splitLayoutFits(page, seal, scale, margin) {
  const w = seal.width * scale;
  const h = seal.height * scale;
  const halfW = w / 2;
  if (w <= 0 || h <= 0) return false;
  return h <= page.height - margin * 2 + 1e-9 && halfW <= page.width - margin * 2 + 1e-9;
}

// 在给定边距盒内把章缩到刚好放下的缩放比
export function fitScale(page, seal, margin) {
  const availH = page.height - margin * 2;
  const availHalfW = page.width - margin * 2;
  return Math.min(1, availH / seal.height, (availHalfW * 2) / seal.width);
}

// 边距协商：按打印端能力，先用最小边距（可用版面最大）；最小边距下章仍放不下就缩章。
// 客户端期望边距仅作记录；若客户端要求小于打印端硬下限，以打印端最小边距为准。
export function negotiatePrintMargins({
  clientMargin = 24,
  printer = { minMargin: 10, maxMargin: 72 },
  page = PAGE_600x800,
  seal = { width: 100, height: 100 },
} = {}) {
  const client = Number(clientMargin) || 0;
  const printerMin = Number(printer.minMargin ?? printer.min ?? 10) || 0;
  const printerMax = Number(printer.maxMargin ?? printer.max ?? printerMin) || printerMin;
  // 候选边距升序：第一个就是「最小边距」
  const candidates = [...new Set([printerMin, client, printerMax].filter((m) => m >= 0))].sort((a, b) => a - b);
  const steps = [];
  for (const m of candidates) {
    steps.push({ margin: m, scale: 1, fits: splitLayoutFits(page, seal, 1, m) });
  }
  const minFits = splitLayoutFits(page, seal, 1, printerMin);
  let effectiveMargin = printerMin;
  let scale = 1;
  let negotiatedBy = 'min_margin_first';
  if (!minFits) {
    scale = Math.max(0.01, round4(fitScale(page, seal, printerMin)));
    negotiatedBy = 'min_margin_then_shrink_seal';
    steps.push({ margin: printerMin, scale, fits: splitLayoutFits(page, seal, scale, printerMin), action: 'shrink_seal' });
  }
  return {
    ok: true,
    effectiveMargin,
    margin: effectiveMargin,
    scale: round4(scale),
    shrunk: scale < 1,
    negotiatedBy,
    clientMargin: client,
    printerMin,
    printerMax,
    clientBelowPrinterMin: client < printerMin - 1e-9,
    steps,
  };
}

// 纵向偏移由装订线位置定出：anchor 是装订线在页边上的纵向锚点（默认页中），
// 章中心对齐锚点，再夹进协商边距给出的可印纵向盒。边距变化 → 夹回边界 → 偏移随之确定。
export function computeBindingY({ pageHeight, sealHeight, margin, binding = {} } = {}) {
  let anchorY;
  if (typeof binding.y === 'number') {
    anchorY = binding.y;
  } else if (typeof binding.position === 'number') {
    anchorY = pageHeight * binding.position;
  } else if (binding.position === 'top') {
    anchorY = pageHeight * 0.12;
  } else if (binding.position === 'bottom') {
    anchorY = pageHeight * 0.88;
  } else {
    anchorY = pageHeight / 2; // 'center' / 默认：装订线在页边中部
  }
  const rawY = anchorY - sealHeight / 2;
  const y = clamp(rawY, margin, pageHeight - margin - sealHeight);
  return { y: round2(y), rawY: round2(rawY), anchorY: round2(anchorY), clamped: Math.abs(y - rawY) > 1e-9 };
}

function makePart(pageNo, edge, sliceName, rect, source) {
  return {
    page: pageNo,
    edge, // 该半章贴在本页的哪条边
    slice: sliceName, // 来自整枚章图片的哪一半
    rect: { ...rect, x: round2(rect.x), y: round2(rect.y), width: round2(rect.width), height: round2(rect.height) },
    source: { ...source }, // 源图像切片坐标（原图像素单位）
    offsetX: source.x, // 切片在整图中的横向起点
    offsetY: rect.y, // 跨页一致的纵向注册偏移
  };
}

// 骑缝切分主函数。
// layout='spread'（默认）：第 1 页右缘放整章左半、第 2 页左缘放右半，两页拼成跨页缝；
// layout='stacked'：物理叠页骑缝模型，两半都放在各自页的同一侧（右缘），叠齐后复原。
// 两半 rect.y 严格相同；同输入两次结果 deepEqual（同一份合同盖两次给出同样页码偏移）。
export function splitCrossPageSeal(input = {}) {
  const {
    seal: sealIn = { width: 100, height: 100 },
    page: pageIn,
    pageCount = 2,
    pages,
    layout = 'spread',
    binding = {},
    clientMargin = 24,
    printer,
    margin: explicitMargin,
    scale: explicitScale,
  } = input;

  const count = pages ?? pageCount;
  if (count < 2) return { ok: false, reason: 'need_two_pages' };
  const seal = normalizeSealSize(sealIn);
  if (seal.width <= 0 || seal.height <= 0) return { ok: false, reason: 'invalid_seal' };
  const page = pageIn ?? { width: 600, height: 800 };

  let negotiation;
  let m;
  let scale;
  if (typeof explicitMargin === 'number') {
    m = explicitMargin;
    scale = explicitScale ?? (splitLayoutFits(page, seal, 1, m) ? 1 : round4(fitScale(page, seal, m)));
    negotiation = { effectiveMargin: m, margin: m, scale: round4(scale), shrunk: scale < 1, negotiatedBy: 'explicit', steps: [] };
  } else {
    negotiation = negotiatePrintMargins({ clientMargin, printer: printer ?? { minMargin: 10, maxMargin: 72 }, page, seal });
    m = negotiation.effectiveMargin;
    scale = explicitScale ?? negotiation.scale;
  }

  const w = seal.width * scale;
  const h = seal.height * scale;
  const halfW = w / 2;
  const bindingY = computeBindingY({ pageHeight: page.height, sealHeight: h, margin: m, binding });
  const y = bindingY.y;
  const srcHalfW = seal.width / 2;

  let parts;
  if (layout === 'stacked') {
    parts = [
      makePart(1, 'right', 'left-half',
        { x: page.width - m - halfW, y, width: halfW, height: h },
        { x: 0, y: 0, width: srcHalfW, height: seal.height }),
      makePart(2, 'right', 'right-half',
        { x: page.width - m - halfW, y, width: halfW, height: h },
        { x: srcHalfW, y: 0, width: srcHalfW, height: seal.height }),
    ];
  } else {
    parts = [
      makePart(1, 'right', 'left-half',
        { x: page.width - m - halfW, y, width: halfW, height: h },
        { x: 0, y: 0, width: srcHalfW, height: seal.height }),
      makePart(2, 'left', 'right-half',
        { x: m, y, width: halfW, height: h },
        { x: srcHalfW, y: 0, width: srcHalfW, height: seal.height }),
    ];
  }

  const offsets = { 1: parts[0].rect.y, 2: parts[1].rect.y };
  const identicalY = parts[0].rect.y === parts[1].rect.y;
  return {
    ok: true,
    layout,
    scale: round4(scale),
    margin: negotiation,
    binding: { ...bindingY, position: binding.position ?? 'center' },
    vertical: { offsetY: y, consistent: identicalY },
    seam: {
      between: [1, 2],
      page1Edge: 'right',
      page2Edge: layout === 'stacked' ? 'right' : 'left',
      cut: 'vertical-center',
    },
    seal: { sourceWidth: seal.width, sourceHeight: seal.height, width: round4(w), height: round4(h), halfWidth: round4(halfW) },
    parts,
    pageOffsets: offsets, // 页码 → 纵向偏移，盖两次必须相同
    registration: { offsetY: y, offsets, identical: identicalY },
    determinismKey: canonicalJSONStable([layout, m, scale, y, page.width, page.height, seal.width, seal.height, binding]),
  };
}

// 把印章位图按竖直方向切成 n 片（骑缝按页切图），返回每片的 RGBA 像素副本
export function sliceSealImage(image, { cuts = 2 } = {}) {
  if (!image || !(image.width > 0) || !(image.height > 0) || !image.data) {
    throw new Error('sliceSealImage: 需要 { width, height, data } 像素图');
  }
  const { width, height, data } = image;
  const Ctor = data.constructor && data.constructor.name === 'Uint8ClampedArray' ? Uint8ClampedArray : Uint8Array;
  const slices = [];
  for (let i = 0; i < cuts; i += 1) {
    const sx0 = Math.floor((width * i) / cuts);
    const sx1 = Math.floor((width * (i + 1)) / cuts);
    const sw = sx1 - sx0;
    const out = new Ctor(sw * height * 4);
    for (let yy = 0; yy < height; yy += 1) {
      for (let xx = 0; xx < sw; xx += 1) {
        const si = (yy * width + (sx0 + xx)) * 4;
        const di = (yy * sw + xx) * 4;
        out[di] = data[si];
        out[di + 1] = data[si + 1];
        out[di + 2] = data[si + 2];
        out[di + 3] = data[si + 3];
      }
    }
    slices.push({ index: i, sourceX: sx0, width: sw, height, data: out });
  }
  return slices;
}

// ============================ 印章图片：透明通道 / 白框修复 ============================

export function luma(r, g, b) {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

// 规则「白色变透明，深色保留」：近白像素 alpha 置 0；
// 从白到深之间按亮度线性给出覆盖率，保证抗锯齿边缘平滑；印章红（深色）原样保留。
// 返回新图像，不修改输入。
export function whiteToTransparent(image, { whiteThreshold = 240, darkThreshold = 150 } = {}) {
  const { width, height, data } = image;
  const out = new Uint8ClampedArray(data.length);
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const a0 = data[i + 3] / 255;
    const L = luma(r, g, b);
    let coverage;
    if (L >= whiteThreshold) coverage = 0;
    else if (L <= darkThreshold) coverage = 1;
    else coverage = (whiteThreshold - L) / (whiteThreshold - darkThreshold);
    out[i] = r;
    out[i + 1] = g;
    out[i + 2] = b;
    out[i + 3] = Math.round(clamp(a0 * coverage, 0, 1) * 255);
  }
  return { width, height, data: out };
}
export const removeWhiteBackground = whiteToTransparent;

// 标准 alpha 合成：把前景印章合成到背景色（{r,g,b}）或同尺寸背景图上，输出不透明 RGBA。
// 这是「按背景色合成」路线：透明/白色区域直接落为背景色，深色章保留，白框消失。
export function flattenOverBackground(fore, background) {
  const { width, height, data: fd } = fore;
  const bd = background?.data ?? null;
  const bgColor = bd ? null : background ?? { r: 255, g: 255, b: 255 };
  const out = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < fd.length; i += 4) {
    const a = fd[i + 3] / 255;
    const br = bd ? bd[i] : bgColor.r;
    const bg = bd ? bd[i + 1] : bgColor.g;
    const bb = bd ? bd[i + 2] : bgColor.b;
    // 前景已按白抠过则 a 已含覆盖率；普通 PNG 直接做 src-over
    out[i] = Math.round(fd[i] * a + br * (1 - a));
    out[i + 1] = Math.round(fd[i + 1] * a + bg * (1 - a));
    out[i + 2] = Math.round(fd[i + 2] * a + bb * (1 - a));
    out[i + 3] = 255;
  }
  return { width, height, data: out };
}

// 专色版：抽出墨量覆盖率作为单通道版，颜色交给专色（如印章红 SEAL_RED）。
// 打印端走 Separation/专色 plate，不再把 alpha  flatten 成白色。
export function extractSpotPlate(image, { spot = { name: 'SEAL_RED', rgb: [192, 57, 43] }, whiteThreshold = 240, darkThreshold = 150 } = {}) {
  const keyed = whiteToTransparent(image, { whiteThreshold, darkThreshold });
  const coverage = new Uint8Array(keyed.width * keyed.height);
  for (let i = 0, p = 0; i < keyed.data.length; i += 4, p += 1) {
    coverage[p] = keyed.data[i + 3]; // 抠图后的 alpha 即墨量覆盖
  }
  return {
    mode: 'spot-color',
    format: 'spot-plate-v1',
    spot: { name: spot.name, rgb: spot.rgb ?? spot.color ?? [192, 57, 43] },
    width: keyed.width,
    height: keyed.height,
    coverage,
  };
}

// 打印前准备：strategy='spot' 出专色版；'composite' 按背景合成；'keyout' 只做白转透明；
// 'auto'：给了背景就合成，否则抠白。
export function prepareSealForPrint(image, { strategy = 'auto', background = null, spot = null, ...opts } = {}) {
  if (strategy === 'spot') return extractSpotPlate(image, { spot: spot ?? undefined, ...opts });
  if (strategy === 'composite') {
    if (!background) throw new Error('prepareSealForPrint: composite 策略需要 background');
    return { mode: 'composited', image: flattenOverBackground(image, background) };
  }
  if (strategy === 'keyout') return { mode: 'keyed', image: whiteToTransparent(image, opts) };
  if (strategy === 'auto') {
    return background
      ? { mode: 'composited', image: flattenOverBackground(image, background) }
      : { mode: 'keyed', image: whiteToTransparent(image, opts) };
  }
  throw new Error(`未知打印策略: ${strategy}`);
}

// ============================ 文档哈希 / 盖章后不可变 / 重盖规划 ============================

// 稳定序列化：对象键排序，数组保序，保证同一逻辑文档哈希与键顺序无关
export function canonicalJSON(value) {
  if (value === null) return 'null';
  const t = typeof value;
  if (t === 'string') return JSON.stringify(value);
  if (t === 'number' || t === 'boolean') return JSON.stringify(value);
  if (t === 'undefined') return 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJSON).join(',')}]`;
  if (value instanceof Uint8Array) return `{"__u8__":[${Array.from(value).join(',')}]}`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJSON(value[k])}`).join(',')}}`;
}
export const canonicalJSONStable = canonicalJSON;

// 文档内容/结构哈希：运行时内置 SHA-256，输出与对方验签端一致的十六进制摘要
export function sha256Hex(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex');
}

export function hashValue(value) {
  return sha256Hex(canonicalJSON(value));
}

// 单页内容哈希：只覆盖页面内容（文字/表格/元素），不含印章状态与它在文档中的位置
export function pageContentHash(page) {
  if (page && Object.prototype.hasOwnProperty.call(page, 'content')) {
    return hashValue({ page: page.id ?? null, content: page.content });
  }
  // 兼容直接传内容对象 / 带运行时字段的页对象
  const projection = { ...(page ?? {}) };
  delete projection.seals;
  delete projection.seal;
  delete projection.sealRecord;
  delete projection.hash;
  delete projection.updatedAt;
  delete projection.lockedBy;
  return hashValue(projection);
}

// 文档哈希：覆盖页序（结构）+ 每一页内容哈希。盖章后调页序会改变这个哈希 → 验签失败
export function documentHash(doc) {
  const pages = doc.pages ?? [];
  return hashValue({
    v: 1,
    order: pages.map((p) => p.id),
    pages: pages.map((p) => pageContentHash(p)),
  });
}
export const hashDocument = documentHash;

// 盖章时固化验签记录
export function createSealRecord(doc, { sealedBy = 'approver', version = 1 } = {}) {
  const pages = doc.pages ?? [];
  const pageHashes = {};
  for (const p of pages) pageHashes[p.id] = pageContentHash(p);
  const order = pages.map((p) => p.id);
  return Object.freeze({
    version,
    sealedBy,
    sealedHash: documentHash(doc),
    pageHashes: Object.freeze(pageHashes),
    order: Object.freeze([...order]),
  });
}

// 对方验签：重算文档哈希并与盖章记录比对，同时逐页给出变化
export function verifyDocument(doc, record) {
  const actualHash = documentHash(doc);
  const currentHashes = {};
  for (const p of doc.pages ?? []) currentHashes[p.id] = pageContentHash(p);
  const currentOrder = (doc.pages ?? []).map((p) => p.id);
  const changedPages = [];
  const ids = new Set([...Object.keys(record.pageHashes ?? {}), ...Object.keys(currentHashes)]);
  for (const id of ids) {
    const before = record.pageHashes?.[id] ?? null;
    const after = currentHashes[id] ?? null;
    if (before !== after) {
      changedPages.push({
        id,
        beforeHash: before,
        afterHash: after,
        reason: before == null ? 'page_added' : after == null ? 'page_removed' : 'content_changed',
      });
    }
  }
  const orderChanged = canonicalJSON(currentOrder) !== canonicalJSON(record.order ?? []);
  const valid = actualHash === record.sealedHash;
  return {
    valid,
    ok: valid,
    reason: valid ? 'ok' : 'document_hash_mismatch',
    sealedHash: record.sealedHash,
    actualHash,
    changedPages,
    orderChanged,
  };
}
export const verifySealDocument = verifyDocument;

// 重盖规划：以盖章记录里的逐页内容哈希为依据，识别受影响页；
// 内容哈希变了、页位置变了（调序）、新增页都算受影响；删除页单独上报。
export function planReseal(doc, record) {
  const pages = doc.pages ?? [];
  const currentMap = new Map(pages.map((p) => [p.id, p]));
  const currentHashes = Object.fromEntries(pages.map((p) => [p.id, pageContentHash(p)]));
  const currentOrder = pages.map((p) => p.id);

  const contentChangedIds = [];
  const positionChangedIds = [];
  const removedPages = [];
  const addedPages = [];
  const reasons = new Map();
  const addReason = (id, reason) => {
    if (!reasons.has(id)) reasons.set(id, new Set());
    reasons.get(id).add(reason);
  };

  for (const id of record.order ?? []) {
    if (!currentMap.has(id)) {
      removedPages.push(id);
      continue;
    }
    if ((record.pageHashes?.[id] ?? null) !== currentHashes[id]) {
      contentChangedIds.push(id);
      addReason(id, 'content_changed');
    }
    const beforePos = record.order.indexOf(id);
    const afterPos = currentOrder.indexOf(id);
    if (beforePos !== afterPos) {
      positionChangedIds.push(id);
      addReason(id, 'position_changed');
    }
  }
  for (const id of currentOrder) {
    if (!(id in (record.pageHashes ?? {}))) {
      addedPages.push(id);
      addReason(id, 'page_added');
    }
  }

  const affectedIds = [...new Set([...contentChangedIds, ...positionChangedIds, ...addedPages])];
  const affectedPages = affectedIds.map((id) => ({ id, reasons: [...(reasons.get(id) ?? [])] }));
  const affectedSet = new Set(affectedIds);
  const unchangedPages = currentOrder.filter(
    (id) => !affectedSet.has(id) && (record.pageHashes?.[id] ?? null) === currentHashes[id],
  );
  const orderChanged = canonicalJSON(currentOrder) !== canonicalJSON(record.order ?? []);
  // 删除页虽然无法对其重盖，但文档结构已被破坏，整份合同必须走重盖/重新固签流程
  const needReseal = affectedIds.length > 0 || removedPages.length > 0;
  return {
    ok: true,
    needReseal,
    orderChanged,
    plan: needReseal ? 'reseal_affected_only' : 'no_reseal_needed',
    affectedPages,
    affectedIds,
    unchangedPages,
    contentChangedIds,
    positionChangedIds,
    addedPages,
    removedPages,
  };
}
export const planResealPages = planReseal;

// 盖章后不可变守卫：当前文档与盖章记录不一致时，直接改结构/内容被拒绝，
// 必须走 executeReseal（重盖）流程。
export function guardPostSealMutation(doc, record) {
  const verification = verifyDocument(doc, record);
  if (verification.valid) return { allowed: true, reason: 'unchanged', verification };
  const plan = planReseal(doc, record);
  return {
    allowed: false,
    reason: 'sealed_document_immutable',
    message: '盖章后不得修改文档结构或内容；如需变更，必须按内容哈希识别受影响页并重盖',
    verification,
    plan,
  };
}

// 执行重盖：只对规划出的受影响页调用 resealPage（函数或 {pageId: spec} 映射），
// 未受影响页保留原章；最后固化新的验签记录并自验。
export function executeReseal(doc, record, resealPage) {
  const plan = planReseal(doc, record);
  const sealsApplied = {};
  const resealedPages = [];
  for (const { id } of plan.affectedPages) {
    const page = (doc.pages ?? []).find((p) => p.id === id);
    const spec = typeof resealPage === 'function' ? resealPage(id, page, plan) : resealPage?.[id];
    sealsApplied[id] = spec ?? { resealed: true };
    resealedPages.push(id);
  }
  const newRecord = createSealRecord(doc, { sealedBy: record.sealedBy ?? 'approver' });
  return {
    plan,
    resealedPages,
    sealsApplied,
    record: newRecord,
    verify: verifyDocument(doc, newRecord),
  };
}

// ============================ 并发盖章：按页加锁 ============================

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 页级锁管理器：锁粒度就是页；同一页同时只允许一个盖章临界区
export function createPageLockManager({ clock = () => Date.now(), defaultTtlMs = 30_000, pollMs = 2 } = {}) {
  const locks = new Map();
  let seq = 0;

  function reap(pageId, now) {
    const l = locks.get(pageId);
    if (l && l.expiresAt <= now) {
      locks.delete(pageId);
      return true;
    }
    return false;
  }

  const manager = {
    acquire(pageId, { owner = 'anonymous', ttlMs = defaultTtlMs, token } = {}) {
      const now = clock();
      reap(pageId, now);
      const existing = locks.get(pageId);
      if (existing) {
        return { ok: false, reason: 'locked', pageId, token: existing.token, heldBy: existing.owner, expiresAt: existing.expiresAt };
      }
      const tok = token ?? `lock-${pageId}-${(seq += 1)}`;
      const lock = { pageId, token: tok, owner, acquiredAt: now, expiresAt: now + ttlMs };
      locks.set(pageId, lock);
      return { ok: true, pageId, token: tok, owner, ttlMs, expiresAt: lock.expiresAt };
    },
    release(pageId, token) {
      const l = locks.get(pageId);
      if (!l) return { ok: false, reason: 'not_locked', pageId };
      if (l.token !== token) return { ok: false, reason: 'not_holder', pageId };
      locks.delete(pageId);
      return { ok: true, pageId };
    },
    renew(pageId, token, ttlMs = defaultTtlMs) {
      const l = locks.get(pageId);
      if (!l || l.token !== token) return { ok: false, reason: 'not_holder', pageId };
      l.expiresAt = clock() + ttlMs;
      return { ok: true, pageId, expiresAt: l.expiresAt };
    },
    isLocked(pageId, now = clock()) {
      reap(pageId, now);
      return locks.has(pageId);
    },
    heldBy(pageId) {
      return locks.get(pageId)?.owner ?? null;
    },
    async waitAcquire(pageId, opts = {}) {
      const { waitTimeoutMs = 5000, sleep = defaultSleep, ...acqOpts } = opts;
      const start = clock();
      let last = null;
      for (;;) {
        last = manager.acquire(pageId, acqOpts);
        if (last.ok) return last;
        if (clock() - start >= waitTimeoutMs) return last;
        await sleep(opts.pollMs ?? pollMs);
      }
    },
    async withLock(pageId, fn, opts = {}) {
      const lock = await manager.waitAcquire(pageId, opts);
      if (!lock.ok) return { ok: false, reason: 'lock_timeout', pageId, lock };
      try {
        const value = await fn(lock);
        return { ok: true, value, lock };
      } finally {
        manager.release(pageId, lock.token);
      }
    },
  };
  return manager;
}
export const createLockManager = createPageLockManager;

// 锁持有时间由一次盖章的耗时定出：盖章 durationMs 外加少量崩溃兜底宽限
export function lockHoldForSeal(durationMs, { graceMs = 50 } = {}) {
  return Math.max(1, Math.ceil(Number(durationMs) + graceMs));
}
export const sealLockTtl = lockHoldForSeal;

// 带页锁的盖章存储：读—改—写整个发生在页锁临界区内，
// 两个审批人同时盖同一页时两次章都会留下（修复丢失更新）；不同页互不阻塞。
export function createPageSealStore({ lockManager = createPageLockManager(), sleep = defaultSleep } = {}) {
  const pages = new Map();
  let sealSeq = 0;
  const bucket = (pageId) => {
    if (!pages.has(pageId)) pages.set(pageId, []);
    return pages.get(pageId);
  };
  return {
    lockManager,
    async sealPage(pageId, seal = {}, { owner = 'approver', durationMs = 20, ttlMs, waitTimeoutMs = 5000 } = {}) {
      const ttl = ttlMs ?? lockHoldForSeal(durationMs);
      const result = await lockManager.withLock(
        pageId,
        async () => {
          await sleep(durationMs); // 一次盖章耗时：定位/切图/合成/哈希/写回
          const arr = bucket(pageId);
          const record = {
            id: seal.id ?? `seal-${pageId}-${(sealSeq += 1)}`,
            pageId,
            owner,
            durationMs,
            seq: arr.length + 1,
            ...seal,
          };
          arr.push(record);
          return record;
        },
        { owner, ttlMs: ttl, sleep, waitTimeoutMs },
      );
      if (!result.ok) return { ok: false, reason: result.reason ?? 'lock_failed', pageId };
      return { ok: true, pageId, seal: result.value, count: bucket(pageId).length };
    },
    getSeals(pageId) {
      return [...bucket(pageId)];
    },
    count(pageId) {
      return bucket(pageId).length;
    },
  };
}

// ============================ 验收质量报告：三项误差 ≤ 两成 + 双盖同偏移 ============================

function buildQualityDocument() {
  return {
    id: 'contract-quality',
    pages: [
      { id: 'p1', content: { title: '采购合同', amount: '人民币壹拾万元整', table: [['项目', '金额'], ['货款', '100000']] } },
      { id: 'p2', content: { title: '签署页', signature: '甲方/乙方签章栏', date: '2026-12-07' } },
      { id: 'p3', content: { title: '附件', clauses: ['交付', '验收', '违约'] } },
    ],
  };
}

// 跑固定夹具上的三项指标，输出可直接断言的误差与通过情况
export function sealQualityReport(options = {}) {
  const tolerance = options.tolerance ?? SEAL_METRICS.tolerance;
  const seal = { width: 100, height: 100 };

  // 1) 推荐位误差：推荐矩形与关键区并集的相交面积占章面积比例（应为 0）+ 双算一致性
  let recMaxConflict = 0;
  let recDeterministic = true;
  const recDetails = [];
  for (const t of Object.values(TEMPLATES)) {
    const r1 = recommendPosition(t, seal);
    const r2 = recommendPosition(t, seal);
    if (canonicalJSON(r1) !== canonicalJSON(r2)) recDeterministic = false;
    let conflict = 0;
    for (const region of keyRegionList(t)) conflict += intersectionArea(r1.position, region);
    const error = conflict / (seal.width * seal.height);
    recMaxConflict = Math.max(recMaxConflict, error);
    recDetails.push({ templateId: t.id, x: r1.position.x, y: r1.position.y, conflictArea: conflict, error: round4(error) });
  }

  // 2) 骑缝切分误差：两半纵向错位 / 章高、半宽误差 / 双盖偏移不一致
  let splitAlignErr = 0;
  let splitHalfErr = 0;
  let splitDetOffsetMismatch = 0;
  const splitDetails = [];
  for (const t of Object.values(TEMPLATES)) {
    const base = { seal, page: t.page, binding: { position: 'center' } };
    const r1 = splitCrossPageSeal(base);
    const r2 = splitCrossPageSeal(base);
    const align = Math.abs(r1.parts[0].rect.y - r1.parts[1].rect.y) / seal.height;
    const half = Math.abs(r1.parts[0].rect.width - seal.width / 2) / (seal.width / 2);
    const offsetMismatch = canonicalJSON(r1.pageOffsets) === canonicalJSON(r2.pageOffsets) ? 0 : 1;
    splitAlignErr = Math.max(splitAlignErr, align);
    splitHalfErr = Math.max(splitHalfErr, half);
    splitDetOffsetMismatch = Math.max(splitDetOffsetMismatch, offsetMismatch);
    splitDetails.push({
      templateId: t.id,
      offsetY: r1.pageOffsets[1],
      partsY: r1.parts.map((p) => p.rect.y),
      alignError: round4(align),
      halfWidthError: round4(half),
      doubleSealSameOffset: canonicalJSON(r1.pageOffsets) === canonicalJSON(r2.pageOffsets),
    });
  }
  const crossSplitError = Math.max(splitAlignErr, splitHalfErr);

  // 3) 不可变误差：四类篡改（改内容 / 调页序 / 删页 / 加页）必须全部被验签与重盖规划发现
  const doc = buildQualityDocument();
  const record = createSealRecord(doc);
  const mutationCases = [
    {
      name: 'content_changed',
      doc: { pages: doc.pages.map((p) => (p.id === 'p1' ? { ...p, content: { ...p.content, amount: '人民币壹佰万元整' } } : p)) },
    },
    {
      name: 'order_swapped',
      doc: { pages: [doc.pages[1], doc.pages[0], doc.pages[2]] },
    },
    {
      name: 'page_removed',
      doc: { pages: [doc.pages[0], doc.pages[1]] },
    },
    {
      name: 'page_added',
      doc: { pages: [...doc.pages, { id: 'p4', content: { title: '补充页' } }] },
    },
  ];
  let missed = 0;
  const immutabilityDetails = mutationCases.map((c) => {
    const v = verifyDocument(c.doc, record);
    const plan = planReseal(c.doc, record);
    const detected = !v.valid && plan.needReseal;
    if (!detected) missed += 1;
    return { name: c.name, verified: !v.valid, planned: plan.needReseal, affected: plan.affectedIds, detected };
  });
  const immutabilityError = missed / mutationCases.length;

  const strategy = compareSealStrategies();

  const budgets = {
    recommendation: { error: round4(recMaxConflict), limit: tolerance, pass: recMaxConflict <= tolerance, details: recDetails, deterministic: recDeterministic },
    crossSplit: {
      error: round4(crossSplitError),
      alignError: round4(splitAlignErr),
      halfWidthError: round4(splitHalfErr),
      limit: tolerance,
      pass: crossSplitError <= tolerance && splitDetOffsetMismatch === 0,
      details: splitDetails,
      doubleSealSameOffset: splitDetOffsetMismatch === 0,
    },
    immutability: { error: round4(immutabilityError), missed, total: mutationCases.length, limit: tolerance, pass: immutabilityError <= tolerance, details: immutabilityDetails },
  };
  return {
    tolerance,
    budgets,
    strategy: {
      winner: strategy.winner,
      chosen: strategy.chosen,
      recommendationDominatesFixed: strategy.recommendationDominatesFixed,
      returnRateReductionVsWarning: strategy.returnRateReductionVsWarning,
      rates: {
        template_recommend: strategy.ranked.find((s) => s.strategy === STRATEGY_IDS.TEMPLATE_RECOMMEND)?.errorRate,
        fixed_position: strategy.ranked.find((s) => s.strategy === STRATEGY_IDS.FIXED_POSITION)?.errorRate,
        warning_only: strategy.ranked.find((s) => s.strategy === STRATEGY_IDS.WARNING_ONLY)?.errorRate,
      },
    },
    allPass: budgets.recommendation.pass && budgets.crossSplit.pass && budgets.immutability.pass && recDeterministic,
  };
}
