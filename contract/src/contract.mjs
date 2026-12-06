
// 合同条款确认页：关键条款默认展开、必读门禁、ARIA 状态、打印展开、方案对照
// 哪些条款关键由法务列清单，清单存在服务端条款表里随版本发布，前端只读不自行判断

// 默认展开集合：第一节保底展开，清单内的关键条款一律不能默认收起
// 清单包含第一节且条目都有效时，默认展开节数恰好等于清单条目数
export function defaultOpen(sections, keyClauseIds = []) {
  const key = new Set(keyClauseIds);
  const open = new Set();
  if (sections.length > 0) open.add(sections[0].id);
  for (const s of sections) {
    if (key.has(s.id)) open.add(s.id);
  }
  // 按章节顺序输出，同一份合同重放得到同一个集合
  return sections.filter((s) => open.has(s.id)).map((s) => s.id);
}

// 一次签署的视图状态：纯函数，同输入必同输出，留作举证重放
// termsTable: { version, keyClauseIds }，version 随条款表版本发布
export function createView(sections, termsTable) {
  const keyClauseIds = termsTable?.keyClauseIds ?? [];
  return {
    version: termsTable?.version ?? null,
    // 必读集合 = 清单与实际章节的交集，按章节顺序排
    requiredIds: sections.filter((s) => keyClauseIds.includes(s.id)).map((s) => s.id),
    open: defaultOpen(sections, keyClauseIds),
  };
}

// 展开动作定出记录时间点；同一节重复展开只留最早一次，收起不清记录
export function markExpanded(progress, id, at) {
  const seen = { ...(progress?.seen ?? {}) };
  if (seen[id] === undefined) seen[id] = at;
  return { seen };
}

// 同意门禁：所有必读章节至少被展开过一次，missing 列出还差哪几节
export function canAgree(progress, requiredIds) {
  const seen = progress?.seen ?? {};
  const missing = requiredIds.filter((id) => seen[id] === undefined);
  return { ok: missing.length === 0, missing };
}

// 勾选框放页面最后，滚到底才点得到；没读够时禁用，双保险
export function consentState(progress, requiredIds) {
  const { ok, missing } = canAgree(progress, requiredIds);
  return { placement: "bottom", disabled: !ok, missing };
}

// 折叠头语义：aria-expanded 跟随状态，展开收起两个值不同，读屏才念得出来
export function headerAria(id, openSet = []) {
  const expanded = openSet.includes(id);
  return {
    "aria-expanded": String(expanded),
    "aria-controls": "panel-" + id,
  };
}

// 面板语义：region 关联折叠头，收起时 hidden
export function panelAria(id, openSet = []) {
  const expanded = openSet.includes(id);
  return {
    id: "panel-" + id,
    role: "region",
    "aria-labelledby": "header-" + id,
    hidden: !expanded,
  };
}

// 进打印：快照当前状态并强制展开全部章节，否则打印件只剩第一节
export function enterPrint(sections, openSet = []) {
  return {
    previousOpen: [...openSet],
    printOpen: sections.map((s) => s.id),
  };
}

// 打印结束后恢复：原本收起的章节打印完仍然是收起的
export function exitPrint(snapshot) {
  return { open: [...snapshot.previousOpen] };
}

// 方案对照 ----------------------------------------------------------------

export const WORDS_PER_MINUTE = 300; // 中文阅读速度估值（字/分钟）
export const STEP_COST_SECONDS = 3; // 分步骤引导每步点击确认的额外耗时
export const ACCEPTABLE_RISK = 0.3; // 合规风险上限，低于才算达标
const RISK_WEIGHTS = { visibility: 0.6, proof: 0.2, gate: 0.2 };

// notice-only 是反例：只在条款上方加一句“请仔细阅读”，没有任何实际约束
const POLICIES = {
  "notice-only": {
    label: "仅加提示语",
    initiallyOpen: (sections) => (sections.length ? [sections[0].id] : []),
    forceAllShown: false,
    requireAck: false,
    gate: false,
  },
  "expand-all": {
    label: "全部展开",
    initiallyOpen: (sections) => sections.map((s) => s.id),
    forceAllShown: true,
    requireAck: false,
    gate: false,
  },
  stepwise: {
    label: "分步骤引导",
    initiallyOpen: (sections) => (sections.length ? [sections[0].id] : []),
    // 每一步强制展示并确认，同意前所有章节实际都过了一遍
    forceAllShown: true,
    requireAck: true,
    gate: true,
  },
};

// 单方案算两个指标：阅读时长（秒，越低越好）与合规风险（0~1，越低越好）
export function evaluatePolicy(policy, sections, { wpm = WORDS_PER_MINUTE, stepCost = STEP_COST_SECONDS } = {}) {
  const cfg = POLICIES[policy];
  if (!cfg) throw new Error("unknown policy: " + policy);
  const totalWords = sections.reduce((n, s) => n + (s.words ?? 0), 0);
  const openIds = new Set(cfg.initiallyOpen(sections));
  const visibleWords = sections
    .filter((s) => openIds.has(s.id))
    .reduce((n, s) => n + (s.words ?? 0), 0);
  // 分步引导首屏只露一节，但流程强制每节都展示，按全程可见计
  const visibility = cfg.forceAllShown ? 1 : totalWords === 0 ? 1 : visibleWords / totalWords;
  const proof = cfg.requireAck ? 1 : 0;
  const gateScore = cfg.gate ? 1 : 0;
  // 风险来源：看不见正文、没有逐节确认、同意动作不受门禁
  const risk =
    RISK_WEIGHTS.visibility * (1 - visibility) +
    RISK_WEIGHTS.proof * (1 - proof) +
    RISK_WEIGHTS.gate * (1 - gateScore);
  const readWords = cfg.requireAck || cfg.forceAllShown ? totalWords : visibleWords;
  const readingTimeSec = readWords / (wpm / 60) + (cfg.requireAck ? sections.length * stepCost : 0);
  return { policy, label: cfg.label, readingTimeSec, risk };
}

// 两条路（全部展开 / 分步骤引导）各算一次，反例一并算用于证明它不达标
export function comparePolicies(sections, opts) {
  return Object.keys(POLICIES).map((p) => evaluatePolicy(p, sections, opts));
}

// 按两个指标挑：先卡风险上限，达标方案里取阅读时长最短；都不达标则取风险最低
export function choosePolicy(results, { maxRisk = ACCEPTABLE_RISK } = {}) {
  const acceptable = results.filter((r) => r.risk <= maxRisk);
  if (!acceptable.length) {
    return [...results].sort((a, b) => a.risk - b.risk)[0].policy;
  }
  return [...acceptable].sort((a, b) => a.readingTimeSec - b.readingTimeSec)[0].policy;
}
