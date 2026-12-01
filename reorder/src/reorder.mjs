// 列表重排策略：
//   1) id 重合率闸门 —— 区分「同一批数据的重排」与「筛选切换后的全新数据」
//   2) 稳定 id 对齐后做 LIS（最长递增子序列）—— 序列内节点不动，序列外每个节点恰好一次移动
//   3) 成本取舍 —— 移动预算 = 重建代价 / 单次移动代价，超出则回退整体重建
// 纯逻辑、不依赖 DOM；执行计划见 executePlan，位置连续动画见 ./flip.mjs。

export const DEFAULT_OVERLAP_THRESHOLD = 0.6;
// 默认成本模型（调用方未给成本时）：重建一行约等于 6 次「单次移动 + FLIP」的代价。
export const DEFAULT_REBUILD_UNITS_PER_ROW = 6;

/**
 * 重合率统计。
 * rate = 交集 / max(旧长度, 新长度)：对筛选导致的长度变化更严格、更直观，
 * 即「较长的那份列表里有多少比例是同一批 id」。
 * jaccard = 交集 / 并集，作为辅助指标（长度不对称时惩罚更重）。
 */
export function overlapStats(oldIds = [], newIds = []) {
  const oldSet = new Set(oldIds);
  const newSet = new Set(newIds);
  // 按新顺序保留共同 id，供 LIS 使用（约定 id 在各自列表内唯一，即 vdom 的 key）。
  const sharedIds = newIds.filter((id) => oldSet.has(id));
  const sharedCount = sharedIds.length;
  const denominator = Math.max(oldIds.length, newIds.length, 1);
  const unionCount = oldSet.size + newSet.size - sharedCount;
  return {
    oldCount: oldIds.length,
    newCount: newIds.length,
    sharedCount,
    overlapRate: sharedCount / denominator,
    jaccard: unionCount > 0 ? sharedCount / unionCount : 1,
    sharedIds,
    oldOnly: oldIds.filter((id) => !newSet.has(id)),
    newOnly: newIds.filter((id) => !oldSet.has(id)),
  };
}

/**
 * 求序列的一个最长严格递增子序列，返回「子序列元素在原序列中的下标」（升序）。
 * O(n log n)：tails[i] 表示长度 i+1 的递增子序列的最小尾值。
 * 用 lower_bound（第一个 >= x）替换，配合 prev 链 reconstruct。
 * 对逆序等平局场景会选出稳定的一个 LIS（逆序时选最后一个元素）。
 */
export function lisIndices(seq = []) {
  const tailsValue = [];
  const tailsIndex = [];
  const prev = new Array(seq.length).fill(-1);

  for (let i = 0; i < seq.length; i++) {
    const x = seq[i];
    let lo = 0;
    let hi = tailsValue.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tailsValue[mid] >= x) hi = mid;
      else lo = mid + 1;
    }
    if (lo > 0) prev[i] = tailsIndex[lo - 1];
    if (lo === tailsValue.length) {
      tailsValue.push(x);
      tailsIndex.push(i);
    } else {
      tailsValue[lo] = x;
      tailsIndex[lo] = i;
    }
  }

  const indices = [];
  let p = tailsIndex.length ? tailsIndex[tailsIndex.length - 1] : -1;
  while (p !== -1) {
    indices.push(p);
    p = prev[p];
  }
  indices.reverse();
  return indices;
}

/** 经典结论：长度 n 的置换，LIS 长度为 L 时，最少移动 n - L 个元素即可得到目标顺序。 */
export function movesBound(length, lisLength) {
  return Math.max(0, length - lisLength);
}

/**
 * 由实测成本标定重合率门槛（可选的调参辅助，默认策略直接用 DEFAULT_OVERLAP_THRESHOLD）。
 * alpha = 重建单行代价 / 单次移动代价 = rebuildCost / (n * moveCost)。
 * 行越重（组件复杂、含图片，重建贵）alpha 越大 -> 门槛越低，越愿意走移动路径；
 * 纯文本轻行（重建便宜、FLIP 布局反而贵）alpha 小 -> 门槛调高，多走重建更划算。
 * 标定曲线只给经验锚点：alpha=2 -> 0.85，alpha=4 -> 0.75，alpha≈10 -> 0.6，alpha>=32 -> 0.4。
 */
export function calibrateThreshold({ rebuildCost, moveCost, length }) {
  if (!(moveCost > 0)) throw new RangeError('moveCost 必须是正数');
  if (!(rebuildCost >= 0)) throw new RangeError('rebuildCost 不能为负');
  const n = Math.max(1, length ?? 1);
  const alpha = rebuildCost / (n * moveCost);
  const tau = 0.95 - 0.1 * Math.log2(Math.max(alpha, 1));
  return Number(Math.min(0.85, Math.max(0.4, tau)).toFixed(3));
}

/**
 * 两道闸的判定。
 * - 身份闸：overlapRate >= threshold（默认 0.6）才认为是同一批数据；
 * - 成本闸：LIS 计划的最小移动数 moveCount <= moveBudget = rebuildCost / moveCost，
 *   即 m 次移动的代价不超过一次整表重建。
 * 任一不过 -> rebuild（整体重建 + 进出动画）；都过 -> move（LIS 移动 + FLIP）。
 */
export function decideMode(stats, moveCount, options = {}) {
  const threshold = options.threshold ?? DEFAULT_OVERLAP_THRESHOLD;
  const moveCost = options.moveCost ?? 1;
  const rebuildCost = options.rebuildCost ?? stats.newCount * DEFAULT_REBUILD_UNITS_PER_ROW;
  if (!(moveCost > 0)) throw new RangeError('moveCost 必须是正数');

  const moveBudget = rebuildCost / moveCost;
  const sameBatch = stats.overlapRate >= threshold;
  const budgetOk = moveCount <= moveBudget;

  let mode;
  let reason;
  if (!sameBatch) {
    mode = 'rebuild';
    reason = 'overlap-below-threshold';
  } else if (!budgetOk) {
    mode = 'rebuild';
    reason = 'move-budget-exceeded';
  } else {
    mode = 'move';
    reason = 'same-batch-reorder';
  }

  return { mode, reason, threshold, moveCount, moveBudget, costRatio: moveBudget };
}

/**
 * 生成一次重排的完整计划。
 *
 * move 模式：
 *   - LIS 对应的共同 id 为锚点（keepIds），它们不产生任何 DOM 移动；
 *   - 其余共同 id 各产生一条 move（恰好 m = k - L 条，达到最少移动数）；
 *   - 新 id 产生 create，消失的 id 产生 remove；
 *   - 每条 placement 带 anchorBefore：新顺序中它右侧最近的 LIS 锚点 id，
 *     没有锚点则为 null（追加到末尾）。按 newIds 顺序执行 insertBefore(anchor)
 *     即可用「每个非锚点节点一次插入」得到目标顺序（见 executePlan）。
 *
 * rebuild 模式：只给判定与重合信息，调用方整体替换列表并播放进出动画。
 */
export function planReorder(oldIds = [], newIds = [], options = {}) {
  const stats = overlapStats(oldIds, newIds);
  const oldPosition = new Map(oldIds.map((id, i) => [id, i]));
  const newPosition = new Map(newIds.map((id, i) => [id, i]));

  // 关键：LIS 的输入是「按稳定 id 对齐后、新顺序里各 id 的旧下标」，
  // 不是按下标对齐的全量序列。全新数据时 sharedIds 为空、L 为 0、移动数为 0。
  const seq = stats.sharedIds.map((id) => oldPosition.get(id));
  const lisInShared = lisIndices(seq);
  const keepIds = lisInShared.map((i) => stats.sharedIds[i]);
  const keepSet = new Set(keepIds);

  // 从右向左扫，为每个非锚点找新顺序中右侧最近的 LIS 锚点。
  const anchorBeforeById = new Map();
  let nextKeep = null;
  for (let i = newIds.length - 1; i >= 0; i--) {
    const id = newIds[i];
    if (keepSet.has(id)) {
      nextKeep = id;
    } else {
      anchorBeforeById.set(id, nextKeep);
    }
  }

  const moves = [];
  const creates = [];
  const placements = [];
  for (const id of newIds) {
    if (keepSet.has(id)) continue;
    const anchorBefore = anchorBeforeById.get(id) ?? null;
    const isShared = oldPosition.has(id);
    const placement = { id, type: isShared ? 'move' : 'create', anchorBefore };
    placements.push(placement);
    if (isShared) {
      moves.push({
        id,
        fromIndex: oldPosition.get(id),
        toIndex: newPosition.get(id),
        anchorBefore,
      });
    } else {
      creates.push({ id, toIndex: newPosition.get(id), anchorBefore });
    }
  }
  const removes = stats.oldOnly.map((id) => ({ id, fromIndex: oldPosition.get(id) }));

  const moveCount = moves.length;
  const decision = decideMode(stats, moveCount, options);
  const moveCost = options.moveCost ?? 1;
  const rebuildCost = options.rebuildCost ?? stats.newCount * DEFAULT_REBUILD_UNITS_PER_ROW;

  return {
    mode: decision.mode,
    reason: decision.reason,
    threshold: decision.threshold,
    costs: { rebuildCost, moveCost, moveBudget: decision.moveBudget },
    overlap: stats,
    lis: { length: keepIds.length, ids: keepIds, seqIndices: lisInShared },
    keepIds,
    moves,
    creates,
    removes,
    placements,
    moveCount,
    minMoveBound: movesBound(stats.sharedCount, keepIds.length),
  };
}

/**
 * 用最小适配器执行 move 计划。适配器契约（真实 DOM 由调用方提供）：
 *   remove(id)                          删除旧节点
 *   place(id, anchorBeforeId | null)    取出已有节点（move）或创建新节点（create），
 *                                       并 insertBefore 到锚点前；anchor 为 null 时 append
 * 执行顺序：先删消失项，再按新顺序放置所有非锚点。LIS 锚点节点全程不被触碰，
 * 因此同一个 DOM 节点（及其组件状态/监听器）得以保留 —— 这是动画不断裂的前提。
 */
export function executePlan(plan, adapter) {
  if (!plan || plan.mode !== 'move') {
    return { applied: false, mode: plan?.mode ?? null, reason: plan?.reason ?? 'no-plan' };
  }
  for (const r of plan.removes) adapter.remove(r.id);
  for (const p of plan.placements) adapter.place(p.id, p.anchorBefore);
  return {
    applied: true,
    moves: plan.moves.length,
    creates: plan.creates.length,
    removes: plan.removes.length,
  };
}
