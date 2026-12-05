
// 空状态：原因分类、行动建议、首次与清空的区别
export function reason(ctx) {
  if (ctx.error) return 'error';
  if (ctx.hasFilter && ctx.totalAll > 0) return 'filtered';
  if (ctx.hasFilter) return 'no_match';
  if (ctx.firstVisit) return 'first';
  return 'empty';
}

// 提示：不同原因给不同的下一步，清空筛选和去创建是两件事
export function action(kind) {
  const table = {
    error: { text: '重试', kind: 'retry' },
    filtered: { text: '清除筛选', kind: 'clear' },
    no_match: { text: '换个关键词', kind: 'edit' },
    first: { text: '创建第一个', kind: 'create' },
    empty: { text: '刷新', kind: 'refresh' },
  };
  return table[kind] ?? table.empty;
}

// 判定：总量为零时不该提示「清除筛选」，因为清了也没有
export function canClear(ctx) {
  return !!(ctx.hasFilter && ctx.totalAll > 0);
}

// 文案长度：空状态文案太长会被截断，要控制在两行以内
export function fits(text, { width = 320, perChar = 14, maxLines = 2 } = {}) {
  const perLine = Math.floor(width / perChar);
  const lines = Math.ceil(String(text ?? '').length / perLine);
  return { lines, ok: lines <= maxLines };
}

// ===== 完整空状态判定：判据看「总量是否为零」，不看「当前列表是否为空」=====
// 病因：旧空状态只有一个分支，新用户一个筛选都没设，也看到
// 「没有找到内容，试试调整筛选条件」。空的原因至少四类，下一步动作完全不同：
//   加载出错          -> 重试
//   总量非零、列表空  -> 筛选所致 -> 清除筛选
//   总量为零          -> 真空 -> 去创建（首次访问文案是「创建第一个」）
//   刚删掉最后一条    -> 已经全部处理完了 -> 完成（靠操作上下文，不能再引导创建）
// 判据写成式子：totalAll === 0 是真空；totalAll > 0 且当前列表为空是筛选所致。
// 判定是纯函数：同一份快照重放任意次，结果逐字段相同（无时间、无随机）。

export const EMPTY_REASONS = Object.freeze({
  ERROR: 'error',             // 加载出错：优先级最高
  ALL_DONE: 'all_done',       // 删掉最后一条之后的操作上下文
  FILTERED: 'filtered',       // 总量非零而当前列表为空：筛选所致
  FIRST: 'first',             // 总量为零且首次访问：新用户
  NO_DATA: 'no_data',         // 总量为零：真的没有数据
  NOT_EMPTY: 'not_empty',     // 当前列表有数据：不该渲染空状态
});

// 操作上下文识别：同一个空列表在不同操作之后含义不同。
// 兼容三类常见写法：动作字段（lastAction/afterAction/operation）+ 动作值，
// 「delete + 最后一条」组合，以及 deletedLast/wasLast 布尔标记。
export function isDeleteLastContext(ctx = {}) {
  const op = ctx.lastAction ?? ctx.afterAction ?? ctx.operation;
  if (op === 'delete-last' || op === 'delete_last' || op === 'deleted-last' || op === 'last-deleted') {
    return true;
  }
  if (op === 'delete' && (ctx.deletedLast || ctx.wasLast || ctx.lastDeleted || ctx.isLast)) {
    return true;
  }
  return !!(ctx.deletedLast || ctx.wasLast || ctx.lastDeleted);
}

// 总量：兼容 totalAll / total / totalCount；非法或负值按 0 处理
// （没有可信的正总量，就按「总量为零」的真空分支走创建引导）。
export function totalCount(ctx = {}) {
  const n = Number(ctx.totalAll ?? ctx.total ?? ctx.totalCount ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

// 当前列表是否为空：数组字段看长度，显式计数字段看是否为 0；
// 空状态组件被渲染时调用方本就保证列表为空，字段缺失时按空处理。
export function isListEmpty(ctx = {}) {
  for (const key of ['items', 'rows', 'list', 'data']) {
    if (Array.isArray(ctx[key])) return ctx[key].length === 0;
  }
  for (const key of ['listLength', 'count', 'pageCount', 'currentCount']) {
    if (typeof ctx[key] === 'number') return ctx[key] === 0;
  }
  return true;
}

// 是否存在生效筛选：布尔标记或非空 filters 数组。
export function hasActiveFilter(ctx = {}) {
  if (ctx.hasFilter === true || ctx.filtered === true) return true;
  return Array.isArray(ctx.filters) && ctx.filters.length > 0;
}

// 原因判定（纯函数）。优先级：错误 > 列表非空（根本不是空状态）>
// 删除最后一条的操作上下文 > 总量为零（真空/首次）> 总量非零而列表空（筛选所致）。
// 注意：「列表是否为空」是进入空状态判定的前提，判据分流只用总量；
// 缺省列表字段时按空状态快照处理（调用方正是在空态下调用）。
export function decideReason(ctx = {}) {
  if (ctx.error) return EMPTY_REASONS.ERROR;
  if (!isListEmpty(ctx)) return EMPTY_REASONS.NOT_EMPTY;
  if (isDeleteLastContext(ctx)) return EMPTY_REASONS.ALL_DONE;
  const total = totalCount(ctx);
  if (total === 0) return ctx.firstVisit ? EMPTY_REASONS.FIRST : EMPTY_REASONS.NO_DATA;
  return EMPTY_REASONS.FILTERED;
}

// ===== 文案体系：类型超过三类就拆成多套文案，不许一句通用话走天下 =====
// 取舍：一套文案省事但会误导（筛选态提示「去创建」，创建了也不解决问题）；
// 五类各一套标题/说明/主动作，维护成本换方向准确。
export const EMPTY_ACTIONS = Object.freeze(['retry', 'clear', 'create', 'done', 'none']);

export const EMPTY_COPY = Object.freeze({
  error: {
    title: '内容加载失败',
    description: '网络或服务暂时不可用，重试一次通常就能恢复。',
    ctaText: '重试',
    action: 'retry',
  },
  all_done: {
    title: '已经全部处理完了',
    description: '最后一条也处理完毕，当前没有待处理的内容。',
    ctaText: '完成',
    action: 'done',
    // 主动作是「收尾」而不是「再创建」；想继续录入的用户可走次级按钮。
    secondary: { ctaText: '新建一条', action: 'create' },
  },
  filtered: {
    title: '没有符合筛选条件的内容',
    description: '总量里还有内容，是当前筛选把结果过滤空了；清除筛选就能看到全部。',
    ctaText: '清除筛选',
    action: 'clear',
  },
  first: {
    title: '还没有内容，从第一条开始',
    description: '这里还没有任何内容，创建第一条，列表就从你开始。',
    ctaText: '创建第一个',
    action: 'create',
  },
  no_data: {
    title: '还没有任何内容',
    description: '列表总量为零，先创建一条内容开始使用吧。',
    ctaText: '去创建',
    action: 'create',
  },
  not_empty: {
    title: '',
    description: '',
    ctaText: '',
    action: 'none',
  },
});

// 旧的通用文案：新用户无筛选时曾误显示这句。仅留作回归对照，
// 任何新分支都不得再使用它（见测试）。
export const LEGACY_GENERIC_COPY = '没有找到内容，试试调整筛选条件';

// 空状态视图模型：判定 + 文案 + 动作一次给出，UI 只负责渲染。
// 返回全新对象且不含时间/随机字段，同一快照 classify 两次 deepEqual。
export function classify(ctx = {}) {
  const reason = decideReason(ctx);
  const copy = EMPTY_COPY[reason] ?? EMPTY_COPY.no_data;
  const state = {
    reason,
    totalAll: totalCount(ctx),
    listEmpty: isListEmpty(ctx),
    hasFilter: hasActiveFilter(ctx),
    title: copy.title,
    description: copy.description,
    action: { kind: copy.action, text: copy.ctaText },
  };
  if (copy.secondary) {
    state.secondaryAction = { kind: copy.secondary.action, text: copy.secondary.ctaText };
  }
  return state;
}

// 重放入口：一批快照过一遍判定，返回原因序列 / 完整视图模型。
// 对账与回归测试用它验证「同一份数据重放两次给同样的判定」。
export function replayReasons(snapshots) {
  return snapshots.map((ctx) => decideReason(ctx));
}

export function replayClassify(snapshots) {
  return snapshots.map((ctx) => classify(ctx));
}

// 拆分判据：空状态类型数超过 3 就该拆文案（本模块可渲染类型 5 个，已拆）。
export function shouldSplitCopy(kindCount, { threshold = 3 } = {}) {
  return kindCount > threshold;
}

// 文案表自检：每个可渲染原因必须有完整标题/说明/按钮文案，
// 且主动作落在已知动作枚举内；不允许存在没有下一步的空状态。
export function validateCopyTable(table = EMPTY_COPY) {
  const problems = [];
  for (const [reason, copy] of Object.entries(table)) {
    if (reason === EMPTY_REASONS.NOT_EMPTY) continue;
    if (!copy.title) problems.push(`${reason}: 缺少 title`);
    if (!copy.description) problems.push(`${reason}: 缺少 description`);
    if (!copy.ctaText) problems.push(`${reason}: 缺少 ctaText`);
    if (!EMPTY_ACTIONS.includes(copy.action)) problems.push(`${reason}: 未知 action ${copy.action}`);
  }
  return { ok: problems.length === 0, problems };
}

// ===== 埋点：空状态单独打点，固定两个维度——空的原因 + 用户接下来的动作 =====
// 有 reason × action 两维，才能算出「某类空状态之后的流失率」；
// 流失率直接决定要不要优化引导，而不是凭感觉改文案。
export const EMPTY_TRACK_EVENT = Object.freeze({
  VIEW: 'empty_state_view',       // 空状态曝光：reason + 当时给出的推荐动作
  ACTION: 'empty_state_action',   // 用户点击下一步：reason + 实际选择的动作
});

// 曝光载荷：纯数据，不盖时间戳（时间由上报层发送时盖），保证重放一致。
export function buildEmptyViewEvent(ctxOrState) {
  const state = ctxOrState && typeof ctxOrState.reason === 'string' && ctxOrState.action
    ? ctxOrState
    : classify(ctxOrState ?? {});
  return {
    event: EMPTY_TRACK_EVENT.VIEW,
    reason: state.reason,
    suggestedAction: state.action?.kind ?? EMPTY_ACTIONS[4],
  };
}

// 用户动作载荷：reason 是曝光时的判定，action 是用户实际的下一步
// （retry/clear/create/done，或 dismiss/leave/close 表示直接离开）。
export function buildEmptyActionEvent(reason, action) {
  return { event: EMPTY_TRACK_EVENT.ACTION, reason, action };
}

// 内存埋点器：emit 是实际上报出口（测试传收集函数，生产传上报 SDK）。
// 事件同时留存在 events 里供本地算漏斗；上报抛错不能打断用户操作。
export function createEmptyTracker(emit = () => {}) {
  const events = [];
  const dispatch = (payload) => {
    events.push(payload);
    try {
      emit(payload);
    } catch {
      /* 上报失败静默：埋点不能影响主流程 */
    }
    return payload;
  };
  return {
    events,
    // 曝光：传上下文快照或 classify 视图模型均可
    view(ctxOrState) {
      return dispatch(buildEmptyViewEvent(ctxOrState));
    },
    // 记录一次用户动作
    act(reason, action) {
      return dispatch(buildEmptyActionEvent(reason, action));
    },
    // 点击空状态按钮的便捷入口：默认取主按钮动作，次按钮显式传入
    click(state, actionKind = state?.action?.kind) {
      const reason = typeof state === 'string' ? state : state.reason;
      return dispatch(buildEmptyActionEvent(reason, actionKind));
    },
  };
}

// 按原因汇总曝光/动作，算漏斗与流失率：
// conversion = actions / views；churnRate = 1 - conversion（夹在 [0,1]）。
// 事件序列由同一个 tracker 产生时，可按原因直接聚合；排序按流失率降序，
// 便于直接得到「最该优化引导的空状态类型」。
export function churnByReason(events) {
  const acc = new Map();
  const ensure = (reason) => {
    if (!acc.has(reason)) acc.set(reason, { reason, views: 0, actions: 0, left: 0 });
    return acc.get(reason);
  };
  for (const e of events) {
    if (!e || typeof e.event !== 'string') continue;
    if (e.event === EMPTY_TRACK_EVENT.VIEW) {
      ensure(e.reason).views += 1;
    } else if (e.event === EMPTY_TRACK_EVENT.ACTION) {
      const row = ensure(e.reason);
      row.actions += 1;
      if (e.action === 'dismiss' || e.action === 'leave' || e.action === 'close') row.left += 1;
    }
  }
  return [...acc.values()]
    .map((r) => {
      const conversion = r.views > 0 ? r.actions / r.views : 0;
      return { ...r, conversion, churnRate: Math.min(1, Math.max(0, 1 - conversion)) };
    })
    .sort((a, b) => b.churnRate - a.churnRate || a.reason.localeCompare(b.reason));
}

// 引导优化优先级：流失率达到阈值（默认 50%）的原因才值得先投入引导改版，
// 按流失率降序返回。
export function guidancePriority(events, { threshold = 0.5 } = {}) {
  return churnByReason(events).filter((r) => r.churnRate >= threshold);
}

// ===== 呈现方式选型：「一句文案 + 一个按钮」 vs 「插图 + 引导步骤」=====
// 前者轻、开发成本低但引导弱；后者重、成本高但转化高。两种各算一次
// 开发成本（人天，越低越好）与转化率（0-1，越高越好），归一化后加权排序；
// 权重在 ±20% 带内扰动而赢家不变，选型结论才算可靠（误差不超过两成）。
export const PRESENTATION_OPTIONS = Object.freeze([
  { id: 'compact', name: '一句文案加一个按钮', devCost: 1, conversion: 0.42 },
  { id: 'guided', name: '一段插图加引导步骤', devCost: 3, conversion: 0.66 },
]);

// 归一化打分：成本分 = minCost / devCost（越低成本分越高），
// 转化分 = conversion / maxConversion（越高转化分越高），再加权。
export function rankPresentations(options = PRESENTATION_OPTIONS, { conversionWeight = 0.5, costWeight = 0.5 } = {}) {
  const maxConversion = Math.max(...options.map((o) => o.conversion));
  const minCost = Math.min(...options.map((o) => o.devCost));
  const weightSum = conversionWeight + costWeight;
  return options
    .map((o) => {
      const costScore = o.devCost > 0 ? minCost / o.devCost : 0;
      const conversionScore = maxConversion > 0 ? o.conversion / maxConversion : 0;
      const score = (conversionScore * conversionWeight + costScore * costWeight) / weightSum;
      return { ...o, costScore, conversionScore, score };
    })
    .sort((a, b) => b.score - a.score);
}

// 鲁棒性检验：权重在 ±20% 带内取三个点，最优呈现始终不变才 stable。
export function robustPresentationWinner(options = PRESENTATION_OPTIONS, { band = 0.2 } = {}) {
  const winner = rankPresentations(options)[0].id;
  const weightPoints = [0.5 * (1 - band), 0.5, 0.5 * (1 + band)];
  for (const conversionWeight of weightPoints) {
    const next = rankPresentations(options, { conversionWeight, costWeight: 1 - conversionWeight })[0].id;
    if (next !== winner) return { winner, stable: false, band };
  }
  return { winner, stable: true, band };
}

// 本模块的选型结论：五类文案要维护、按钮文案受两行限制、纯逻辑库不带插图资产，
// 且 ±20% 权重扰动下 compact 始终第一 -> 默认上轻量方案；
// guided 作为高流失原因（见 guidancePriority）的二期实验，用真实埋点转化率替换
// 上面的规划估值后再跑一次 rankPresentations 即可。
export function chooseEmptyPresentation() {
  const ranked = rankPresentations();
  const robust = robustPresentationWinner();
  return {
    selected: ranked[0].id,
    ranked: ranked.map((o) => ({ id: o.id, score: Number(o.score.toFixed(4)) })),
    ...robust,
  };
}
