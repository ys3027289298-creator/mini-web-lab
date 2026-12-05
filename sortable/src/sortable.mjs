// sortable：拖拽排序的纯逻辑集合（Node ESM，零依赖）
//
// 题面整条链路都在这一层落地，且全部是可重放的纯函数：
//   1) 「从原位置移除，再插到目标位置」的索引错位修正 —— 方向由上/下拖拽定出；
//   2) 分页只改变展示：跨页拖拽按「目标位置所在页」重算全局索引，提交全局顺序；
//   3) 并发提交带版本号：baseVersion 不一致返回 conflict，提示刷新，绝不静默覆盖；
//   4) 两种提交载荷（松手整份顺序 / 单笔「谁移到谁前面」）实算请求体积与冲突画像后选型；
//   5) 同一串拖拽重放任意次得到同样的最终顺序（确定性 reducer）。
//
// 坐标约定（全模块统一）：
//   - 所有数组下标都是 0-based；
//   - 页码 page 是 1-based（第 1 页从 1 开始），页内 localIndex 是 0-based；
//   - slot（插入槽位）基于「移动前的原列表」：slot = k 表示插到原第 k 项之前，
//     slot = n 表示末尾追加；
//   - 旧 API targetIndex 的 to 语义是「悬停锚点项在原列表中的下标」（插到它之前）。

// ---------- 既有基础原语（API 与行为保持不变） ----------

// 拖拽排序：目标位置计算、跨列移动、占位、边界
export function targetIndex(items, from, to, { mode = 'insert', direction } = {}) {
  if (from === to) return { index: from, changed: false };
  if (to < 0 || to >= items.length) return { index: from, changed: false, reason: 'out_of_range' };
  const dir = mode === 'insert'
    ? (direction ?? resolveDragDirection({ fromIndex: from, targetIndex: to }))
    : 'none';
  // 插入模式下目标位置的语义是「插到那一项之前」，移除之后索引可能左移
  const idx = mode === 'insert' ? correctedInsertIndex(to, from, dir) : to;
  const list = [...items];
  const [moved] = list.splice(from, 1);
  list.splice(idx, 0, moved);
  return { index: idx, changed: true, direction: dir };
}

// 跨列：源列扣减、目标列插入，两边的顺序都要保持
export function moveAcross(source, target, from, to) {
  if (from < 0 || from >= source.length) return { ok: false, reason: 'bad_source' };
  const s = [...source];
  const t = [...target];
  const [moved] = s.splice(from, 1);
  t.splice(Math.max(0, Math.min(to, t.length)), 0, moved);
  return { ok: true, source: s, target: t };
}

// 占位：拖动过程中要在目标位置留一个空位，否则列表会跳
export function placeholder(items, index, size) {
  const out = [...items];
  out.splice(Math.max(0, Math.min(index, out.length)), 0, { placeholder: true, size });
  return out;
}

// 边界：拖到列表头尾之外要夹住，不能产生越界索引
export function clampIndex(index, length) {
  if (!(length > 0)) return 0;
  return Math.max(0, Math.min(index, length - 1));
}

// ---------- 1. 方向判定与移除后的索引修正（结论一） ----------

// 拖拽方向：有真实指针位移时以「往上/往下」的实际运动为准（指针 Y 向下增大）；
// 没有指针信息（程序化重放、脚本、测试）时，才退回目标槽与源索引的大小关系。
// 注意：方向的权威来源是拖拽运动，不能只看两个索引的大小——分页/占位符场景里
// 两个索引可能处于不同坐标系（页内局部 vs 全局、移除前 vs 移除后）。
export function resolveDragDirection({ fromIndex, targetIndex, pointerDeltaY = 0 } = {}) {
  if (Number.isFinite(pointerDeltaY) && pointerDeltaY !== 0) {
    return pointerDeltaY > 0 ? 'down' : 'up';
  }
  if (!Number.isInteger(fromIndex) || !Number.isInteger(targetIndex)) return 'none';
  if (targetIndex > fromIndex) return 'down';
  if (targetIndex < fromIndex) return 'up';
  return 'none';
}

// 修正规则的唯一实现，写成式子就是题面那句：
//   目标索引 > 源索引（向下拖）时，移除源之后目标左移一位，插入下标减一；
//   向上拖时移除点在目标之后，目标下标不受影响。
// direction 可由调用方按指针方向显式传入；不传才按索引关系回退判定。
export function correctedInsertIndex(targetIndex, fromIndex, direction) {
  const dir = direction ?? resolveDragDirection({ fromIndex, targetIndex });
  return dir === 'down' ? targetIndex - 1 : targetIndex;
}

function idOf(item, idKey) {
  return item != null && typeof item === 'object' ? item[idKey] : item;
}

// 规范的「先移除、再插入」。返回新数组与计算明细，供 UI、重放、跨页共用。
export function moveToSlot(list, from, slot, { direction } = {}) {
  if (!Array.isArray(list)) return { ok: false, reason: 'not_array', items: [] };
  const n = list.length;
  if (!Number.isInteger(from) || from < 0 || from >= n) {
    return { ok: false, reason: 'bad_source', items: list.slice() };
  }
  if (!Number.isInteger(slot) || slot < 0 || slot > n) {
    return { ok: false, reason: 'bad_slot', items: list.slice() };
  }
  const dir = direction ?? resolveDragDirection({ fromIndex: from, targetIndex: slot });
  const wantedInsertAt = correctedInsertIndex(slot, from, dir);

  const next = list.slice();
  const [moved] = next.splice(from, 1);
  // 正常坐标下 wantedInsertAt 必在 [0, n-1]；这里夹一次只防显式方向与坐标不一致。
  const insertAt = Math.max(0, Math.min(wantedInsertAt, next.length));
  next.splice(insertAt, 0, moved);
  return {
    ok: true,
    items: next,
    moved,
    from,
    slot,
    insertAt,
    direction: dir,
    changed: insertAt !== from,
  };
}

// 前端落点计算：anchor 是指针悬停项在【原列表】中的下标；
// placement='before'（默认，插到悬停项之前）或 'after'（插到它后面，槽位 = anchor+1）。
export function applyTargetMove(list, from, anchor, options = {}) {
  const { placement = 'before', direction, pointerDeltaY = 0 } = options;
  if (!Array.isArray(list)) return { ok: false, reason: 'not_array', items: [] };
  const n = list.length;
  if (!Number.isInteger(from) || from < 0 || from >= n) {
    return { ok: false, reason: 'bad_source', items: list.slice() };
  }
  if (!Number.isInteger(anchor) || anchor < 0 || anchor >= n) {
    return { ok: false, reason: 'bad_anchor', items: list.slice() };
  }
  if (placement !== 'before' && placement !== 'after') {
    return { ok: false, reason: 'bad_placement', items: list.slice() };
  }
  const slot = placement === 'after' ? anchor + 1 : anchor;
  const dir = direction
    ?? resolveDragDirection({ fromIndex: from, targetIndex: slot, pointerDeltaY });
  return moveToSlot(list, from, slot, { direction: dir });
}

// 按稳定 id 移动：把 movedId 插到 beforeId 那一项之前；beforeId 为 null/undefined 表示末尾。
// 用 id 定位天然免疫「移除后索引错位」，也是跨页与事件重放最稳的坐标。
export function moveBeforeById(items, movedId, beforeId, { idKey = 'id' } = {}) {
  if (!Array.isArray(items)) return { ok: false, reason: 'not_array', items: [] };
  const ids = items.map((it) => idOf(it, idKey));
  const from = ids.indexOf(movedId);
  if (from < 0) return { ok: false, reason: 'moved_not_found', items: items.slice() };
  let slot;
  if (beforeId === null || beforeId === undefined) {
    slot = items.length;
  } else {
    const anchor = ids.indexOf(beforeId);
    if (anchor < 0) return { ok: false, reason: 'anchor_not_found', items: items.slice() };
    slot = anchor; // 插到锚点之前：原坐标槽位就是锚点下标
  }
  return moveToSlot(items, from, slot);
}

// 把一次索引拖拽编译成稳定的「谁移到了谁前面」描述（与单笔提交载荷的 move 体同形）。
// placement='after' 时取锚点后一项作为 beforeId；锚点已是末项则 beforeId=null（末尾）。
export function describeTargetMove(items, from, anchor, { placement = 'before', idKey = 'id' } = {}) {
  if (!Array.isArray(items)
    || !Number.isInteger(from) || from < 0 || from >= items.length
    || !Number.isInteger(anchor) || anchor < 0 || anchor >= items.length) {
    return null;
  }
  const movedId = idOf(items[from], idKey);
  let beforeId = null;
  if (placement === 'before') {
    beforeId = idOf(items[anchor], idKey);
  } else {
    const nextIndex = anchor + 1;
    if (nextIndex < items.length) beforeId = idOf(items[nextIndex], idKey);
  }
  return { movedId, beforeId };
}

// ---------- 2. 分页只改变展示：全局索引与跨页重算（结论二） ----------

// 判断列表是否「真的分页」：总数为正且 pageSize 为正、并且 pageSize < total。
// pageSize >= total 时只有一页，跨页拖拽在交互上不存在，不应套用跨页逻辑。
export function isActuallyPaginated(total, pageSize) {
  return Number.isInteger(total) && total > 0
    && Number.isInteger(pageSize) && pageSize > 0
    && pageSize < total;
}

export function pageOffset(page, pageSize) {
  if (!Number.isInteger(page) || page < 1) throw new RangeError('page 必须是从 1 开始的整数');
  if (!Number.isInteger(pageSize) || pageSize <= 0) throw new RangeError('pageSize 必须是正整数');
  return (page - 1) * pageSize;
}

// 1-based 页码 + 页内 0-based 局部下标 → 全局 0-based 下标：g = (page - 1) * pageSize + local
export function localToGlobalIndex(page, localIndex, pageSize) {
  if (!Number.isInteger(localIndex) || localIndex < 0 || localIndex >= pageSize) {
    throw new RangeError('localIndex 必须是 [0, pageSize) 内的整数');
  }
  return pageOffset(page, pageSize) + localIndex;
}

// 全局 0-based 下标 → { page: 1-based, localIndex: 0-based }
export function globalToPage(globalIndex, pageSize) {
  if (!Number.isInteger(pageSize) || pageSize <= 0) throw new RangeError('pageSize 必须是正整数');
  if (!Number.isInteger(globalIndex) || globalIndex < 0) {
    throw new RangeError('globalIndex 必须是非负整数');
  }
  return {
    page: Math.floor(globalIndex / pageSize) + 1,
    localIndex: globalIndex % pageSize,
  };
}

// 取某一页的展示切片；请求页码越界时夹到合法范围，UI 不会因页码超界白屏。
export function paginate(items, page = 1, pageSize = 10) {
  if (!Array.isArray(items)) throw new TypeError('items 必须是数组');
  if (!Number.isInteger(pageSize) || pageSize <= 0) throw new RangeError('pageSize 必须是正整数');
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const requestedPage = page;
  const rawPage = Number.isInteger(page) ? page : 1;
  const safePage = Math.min(Math.max(1, rawPage), totalPages);
  const start = (safePage - 1) * pageSize;
  return {
    page: safePage,
    requestedPage,
    pageSize,
    total,
    totalPages,
    start,
    end: Math.min(total, start + pageSize),
    items: items.slice(start, start + pageSize),
    hasPrev: safePage > 1,
    hasNext: safePage < totalPages,
    paginated: isActuallyPaginated(total, pageSize),
  };
}

// 跨页策略判定：
//   列表没有真正分页 → mode 'none'（没有跨页可言，退化为普通全局移动）；
//   真正分页且配置 crossPage='disable' → mode 'disabled'（跨页拖拽直接禁用）；
//   否则 mode 'recompute'（按目标页重算全局索引）。
export function resolveCrossPagePolicy({ total, pageSize, crossPage = 'recompute' } = {}) {
  if (!isActuallyPaginated(total, pageSize)) {
    return { mode: 'none', allowed: false, reason: 'not_paginated' };
  }
  if (crossPage === 'disable' || crossPage === 'disabled') {
    return { mode: 'disabled', allowed: false, reason: 'cross_page_disabled' };
  }
  return { mode: 'recompute', allowed: true, reason: null };
}

// 跨页拖拽主入口：把源页/目标页的局部坐标翻译成全局槽位，
// 在【完整全局顺序】上做一次方向修正的移除-插入，返回完整新顺序。
// 这是修掉「只提交当前页顺序」的关键：提交物永远是全局顺序（或等价的全局移动描述），
// 分页切片只是这份全局顺序的展示窗口。
export function moveAcrossPages(items, opts = {}) {
  const {
    pageSize = 10,
    fromPage, fromLocal,
    toPage, toLocal,
    placement = 'before',
    crossPage = 'recompute',
    direction,
    pointerDeltaY = 0,
  } = opts;
  if (!Array.isArray(items)) return { ok: false, reason: 'not_array', items: [] };
  const total = items.length;
  const policy = resolveCrossPagePolicy({ total, pageSize, crossPage });
  const crossPageDrag = Number.isInteger(fromPage) && Number.isInteger(toPage) && fromPage !== toPage;

  if (policy.mode === 'disabled') {
    return { ok: false, reason: 'cross_page_disabled', crossPage: true, policy: policy.mode, items: items.slice() };
  }

  let globalFrom;
  let globalAnchor;
  try {
    globalFrom = localToGlobalIndex(fromPage, fromLocal, pageSize);
    globalAnchor = localToGlobalIndex(toPage, toLocal, pageSize);
  } catch (err) {
    return { ok: false, reason: 'bad_page_index', error: err.message, items: items.slice() };
  }
  if (globalFrom >= total || globalAnchor >= total) {
    return { ok: false, reason: 'page_index_out_of_range', items: items.slice() };
  }

  const globalSlot = placement === 'after' ? globalAnchor + 1 : globalAnchor;
  const dir = direction
    ?? resolveDragDirection({ fromIndex: globalFrom, targetIndex: globalSlot, pointerDeltaY });
  const result = moveToSlot(items, globalFrom, globalSlot, { direction: dir });
  return {
    ...result,
    crossPage: crossPageDrag,
    policy: policy.mode,
    globalFrom,
    globalAnchor,
    globalSlot,
  };
}

// ---------- 3. 并发：版本号乐观锁（结论三） ----------

// 版本校验：baseVersion 是客户端加载/上次刷新时拿到的版本；currentVersion 是服务端当前版本。
export function checkVersion(baseVersion, currentVersion) {
  const accepted = Number.isInteger(baseVersion) && baseVersion === currentVersion;
  return { accepted, conflict: !accepted };
}

// 版本化顺序存储（纯内存，模拟服务端的乐观并发控制）。
// 约定：每次成功写入 version + 1；baseVersion 不一致时拒绝写入、返回 conflict 且状态不变，
// 调用方据此提示「刷新后重试」——后提交的那份绝不能静默覆盖先提交的那份。
export function createVersionedOrderStore(initialOrder, { initialVersion = 0, idKey = 'id' } = {}) {
  let order = Array.isArray(initialOrder) ? initialOrder.slice() : [];
  let version = Number.isInteger(initialVersion) ? initialVersion : 0;
  const subscribers = new Set();

  const snapshot = () => ({ order: order.slice(), version });
  const emit = () => {
    for (const fn of subscribers) fn(snapshot());
  };

  // 整份顺序提交只允许重排：长度与 id 集合必须和当前一致（防止把增删项混进排序提交）。
  function sameItemSet(nextOrder) {
    if (!Array.isArray(nextOrder) || nextOrder.length !== order.length) return false;
    const currentIds = order.map((it) => idOf(it, idKey)).sort();
    const nextIds = nextOrder.map((it) => idOf(it, idKey)).sort();
    return currentIds.every((v, i) => Object.is(v, nextIds[i]));
  }

  // 策略一的服务端入口：提交整份全局顺序 + baseVersion。
  function commitOrder({ order: nextOrder, baseVersion } = {}) {
    const versionCheck = checkVersion(baseVersion, version);
    if (!versionCheck.accepted) {
      return {
        ok: false,
        conflict: true,
        reason: 'version_mismatch',
        baseVersion,
        currentVersion: version,
        server: snapshot(),
        signal: 'refresh',
      };
    }
    if (!sameItemSet(nextOrder)) {
      return { ok: false, conflict: false, reason: 'order_shape_mismatch', currentVersion: version, server: snapshot() };
    }
    order = nextOrder.slice();
    version += 1;
    emit();
    return { ok: true, conflict: false, reason: null, version, order: order.slice() };
  }

  // 策略二的服务端入口：提交单笔 { movedId, beforeId } + baseVersion，服务端就地应用。
  // 多笔序列时客户端必须用上一笔响应里的新 version 续提，否则会被自己的版本号挡住。
  function commitMove({ move, baseVersion } = {}) {
    const versionCheck = checkVersion(baseVersion, version);
    if (!versionCheck.accepted) {
      return {
        ok: false,
        conflict: true,
        reason: 'version_mismatch',
        baseVersion,
        currentVersion: version,
        server: snapshot(),
        signal: 'refresh',
      };
    }
    const r = moveBeforeById(order, move?.movedId, move?.beforeId, { idKey });
    if (!r.ok) {
      return { ok: false, conflict: false, reason: r.reason, currentVersion: version, server: snapshot() };
    }
    order = r.items;
    version += 1;
    emit();
    return { ok: true, conflict: false, reason: null, version, order: order.slice(), insertAt: r.insertAt };
  }

  return {
    get: snapshot,
    subscribe(fn) {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
    commitOrder,
    commitMove,
  };
}

// 把提交结果翻译成 UI 信号：冲突 → 提示刷新；其余失败 → 提示重试；成功 → 已保存。
// 这一层保证两个用户不会各自看到「我改成功了」：冲突方拿到的是 shouldRefresh。
export function commitResultSignal(result) {
  if (result?.ok) {
    return { status: 'saved', shouldRefresh: false, message: '顺序已保存' };
  }
  if (result?.conflict) {
    return {
      status: 'conflict',
      shouldRefresh: true,
      message: '顺序已被其他人更新，请刷新到最新顺序后重新拖拽',
      currentVersion: result.currentVersion,
    };
  }
  return { status: 'error', shouldRefresh: false, message: `提交失败：${result?.reason ?? 'unknown'}` };
}

// ---------- 4. 两种提交载荷：请求体积 + 冲突处理对照与选型 ----------

export function utf8ByteLength(text) {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(String(text)).length;
  return Buffer.byteLength(String(text), 'utf8'); // 兜底；Node 18 全局已有 TextEncoder
}

// 策略 A：拖动结束（松手）时提交整份全局顺序，带 baseVersion。
// 一次请求、服务端原子替换；载荷 O(n)，但常见列表规模下只有几百到几千字节。
export function buildFullOrderPayload(order, { version = 0, idKey = 'id' } = {}) {
  const ids = (Array.isArray(order) ? order : []).map((it) => idOf(it, idKey));
  const payload = { type: 'full-order', version, order: ids };
  const json = JSON.stringify(payload);
  return { kind: 'full-order', payload, json, bytes: utf8ByteLength(json) };
}

// 策略 B：每次只提交「谁移到了谁前面」，带 baseVersion。
// 载荷 O(1) 且冲突粒度细，但一串移动要处理顺序、中间态与失败补偿。
export function buildMovePayload(move, { version = 0 } = {}) {
  const payload = {
    type: 'move',
    version,
    move: { movedId: move?.movedId, beforeId: move?.beforeId ?? null },
  };
  const json = JSON.stringify(payload);
  return { kind: 'pairwise-move', payload, json, bytes: utf8ByteLength(json) };
}

function round2(x) {
  return Math.round(x * 100) / 100;
}

// 冲突处理画像：字段都是机制事实（是否原子、有无中间态、是否需要序列号），
// score 是按这些可数机制项扣出的 0..1 安全分，不是主观印象。
// 注意单笔移动提交本身也是一次原子写入 + 一次版本校验；多笔组成一串时，
// 序列整体不是一个事务，才产生中间态、顺序与失败补偿负担。
export function conflictProfile(kind, { moveCount = 1 } = {}) {
  if (kind === 'full-order') {
    return {
      kind,
      requestsPerSequence: 1,
      versionChecksPerCommit: 1,
      atomicWrite: true,
      intermediateStates: false,
      sequenceRequired: false,
      partialFailureRecovery: 'none',
      conflictGranularity: 'whole-gesture',
      score: 1,
    };
  }
  const multi = moveCount > 1;
  return {
    kind,
    requestsPerSequence: moveCount,
    versionChecksPerCommit: 1,
    atomicWrite: !multi,
    intermediateStates: multi,
    sequenceRequired: multi,
    partialFailureRecovery: multi ? 'compensate-or-rebase' : 'none',
    conflictGranularity: 'per-move',
    // 多笔序列：整体非原子 -0.25；存在中间顺序态 -0.2；
    // 需要序号/幂等保证按序生效 -0.15；中途失败要补偿或 rebase -0.15。
    // 单笔拖拽没有这些序列负担，冲突安全性与整份提交同级，差异只在载荷体积。
    score: round2(1 - (multi ? 0.25 + 0.2 + 0.15 + 0.15 : 0)),
  };
}

// 实算两种策略在给定规模/拖动串长度下的请求体积与冲突画像。
// id 用固定宽度的确定性方案（item_0001 …），保证数字可复现、不是随手常量。
export function compareSubmitStrategies({
  size = 12,
  idWidth = 4,
  moveCount = 3,
  sizes = [12, 50, 200, 1000],
} = {}) {
  const makeIds = (n) => Array.from({ length: n }, (_, i) => `item_${String(i + 1).padStart(idWidth, '0')}`);
  const ids = makeIds(size);
  const middle = ids[Math.min(ids.length - 1, Math.floor(ids.length / 2))];

  const fullPerRequest = buildFullOrderPayload(ids, { version: 1 }).bytes;
  const movePerRequest = buildMovePayload({ movedId: ids[0], beforeId: middle }, { version: 1 }).bytes;

  const strategies = [
    {
      kind: 'full-order',
      perRequestBytes: fullPerRequest,
      requestCount: moveCount,
      totalBytes: fullPerRequest * moveCount,
      conflict: conflictProfile('full-order', { moveCount }),
      fitsPayloadBudget: (budget) => fullPerRequest <= budget,
    },
    {
      kind: 'pairwise-move',
      perRequestBytes: movePerRequest,
      requestCount: moveCount,
      totalBytes: movePerRequest * moveCount,
      conflict: conflictProfile('pairwise-move', { moveCount }),
      fitsPayloadBudget: (budget) => movePerRequest <= budget,
    },
  ];

  // 体积随列表规模的曲线（每笔请求字节，与拖动串长度无关）
  const curve = sizes.map((n) => {
    const curveIds = makeIds(n);
    return {
      size: n,
      fullOrderBytes: buildFullOrderPayload(curveIds, { version: 1 }).bytes,
      moveBytes: buildMovePayload(
        { movedId: curveIds[0], beforeId: curveIds[Math.floor(n / 2)] },
        { version: 1 },
      ).bytes,
    };
  });

  return {
    workload: { size, idScheme: `item_${'0'.repeat(idWidth)}`, moveCount },
    strategies,
    curve,
  };
}

// 按「请求体积 + 冲突处理」两项排序：体积分越小字节越高；冲突分取机制画像分。
// 默认权重偏向冲突安全（题面的核心事故是静默覆盖），权重可按场景调整。
export function rankSubmitStrategies(comparison, { volumeWeight = 0.4, conflictWeight = 0.6 } = {}) {
  const entries = comparison.strategies;
  const maxTotalBytes = Math.max(...entries.map((e) => e.totalBytes), 1);
  const scored = entries.map((e) => {
    const volumeScore = 1 - e.totalBytes / maxTotalBytes; // 最省体积的策略得 1
    const conflictScore = e.conflict.score;
    return {
      kind: e.kind,
      totalBytes: e.totalBytes,
      perRequestBytes: e.perRequestBytes,
      requestCount: e.requestCount,
      volumeScore: round2(volumeScore),
      conflictScore: e.conflict.score,
      score: round2(volumeWeight * volumeScore + conflictWeight * conflictScore),
      conflict: e.conflict,
    };
  });
  // 总分降序；平分时体积小的优先；再平分按名字稳定排序（不依赖遍历顺序）。
  return scored.sort(
    (a, b) => (b.score - a.score)
      || (a.totalBytes - b.totalBytes)
      || String(a.kind).localeCompare(String(b.kind)),
  );
}

// 选型：先过载荷预算闸（整份顺序单请求超过 maxFullBytes 预算则只能选单笔），
// 否则按两项加权排名取第一。返回排名与选中项，决策过程可复算。
export function chooseSubmitStrategy(comparison, options = {}) {
  const { volumeWeight = 0.4, conflictWeight = 0.6, maxFullBytes = null } = options;
  const ranking = rankSubmitStrategies(comparison, { volumeWeight, conflictWeight });
  if (maxFullBytes != null) {
    const full = comparison.strategies.find((s) => s.kind === 'full-order');
    if (full && full.perRequestBytes > maxFullBytes) {
      const chosen = ranking.find((r) => r.kind === 'pairwise-move') ?? ranking[0];
      return { chosen: chosen.kind, reason: `full-order 单请求 ${full.perRequestBytes}B 超过预算 ${maxFullBytes}B`, ranking, budgeted: true };
    }
  }
  return { chosen: ranking[0].kind, reason: `加权分最高（体积权重 ${volumeWeight}、冲突权重 ${conflictWeight}）`, ranking, budgeted: false };
}

// 提交时机对照（题面取舍：每次拖动都提交 vs 松手才提交）。请求数是精确计数；
// 冲突窗口只描述机制差异，不编造耗时数字。
export function compareSubmitTiming({ gestures = 1, eventsPerGesture = 10 } = {}) {
  return {
    'on-release': {
      requests: gestures,
      realtime: false,
      versionIncrements: gestures,
      conflictWindow: 'baseVersion 从加载/上次刷新持有到松手提交，窗口覆盖整个拖拽手势',
    },
    'every-event': {
      requests: gestures * eventsPerGesture,
      realtime: true,
      versionIncrements: gestures * eventsPerGesture,
      conflictWindow: '每次移动事件都提交，请求密集；版本号连续递增，客户端必须逐笔回写新版本',
    },
  };
}

// ---------- 5. 确定性重放（同一串拖动两次得到同一最终顺序） ----------

// 重放一串索引拖拽。moves 与前端记录同形：{ from, to, direction?, placement?, pointerDeltaY? }，
// 逐笔作用在「演进中的列表」上（每笔的下标都是当时列表的下标，和真实拖拽一致）。
// 纯函数：不修改 initial，不依赖时间/随机/外部状态。
export function replayDragSequence(initial, moves = []) {
  let current = Array.isArray(initial) ? initial.slice() : [];
  const trace = [];
  for (let i = 0; i < moves.length; i += 1) {
    const move = moves[i] ?? {};
    const r = applyTargetMove(current, move.from, move.to, move);
    trace.push({
      step: i,
      ok: r.ok,
      reason: r.reason ?? null,
      insertAt: r.insertAt ?? null,
      direction: r.direction ?? null,
      changed: r.changed ?? null,
    });
    if (!r.ok) return { ok: false, items: current, trace, failedStep: i, reason: r.reason };
    current = r.items;
  }
  return { ok: true, items: current, trace };
}

// 重放一串稳定 id 移动日志：ops = [{ movedId, beforeId }]（可带 seq）。
// 与索引序列相比，id 日志不受中间下标变化影响，适合跨设备/跨会话重放。
export function replayMoveLog(initial, ops = [], { idKey = 'id' } = {}) {
  let current = Array.isArray(initial) ? initial.slice() : [];
  const trace = [];
  for (let i = 0; i < ops.length; i += 1) {
    const op = ops[i] ?? {};
    const r = moveBeforeById(current, op.movedId, op.beforeId, { idKey });
    trace.push({ step: i, ok: r.ok, reason: r.reason ?? null, insertAt: r.insertAt ?? null });
    if (!r.ok) return { ok: false, items: current, trace, failedStep: i, reason: r.reason };
    current = r.items;
  }
  return { ok: true, items: current, trace };
}

// ---------- 端到端小工厂：把分页视图 + 版本化存储 + 拖拽提交串起来 ----------

// 创建一个带分页的排序会话。它是题面完整链路的可执行模型：
// 视图按 pageSize 切片；同页/跨页拖拽都先在全局坐标算出完整新顺序，
// 再通过版本化 store 提交；版本冲突由 store 返回，UI 层用 commitResultSignal 提示刷新。
export function createSortableList({
  items,
  pageSize = 10,
  crossPage = 'recompute',
  initialVersion = 0,
  idKey = 'id',
} = {}) {
  const store = createVersionedOrderStore(items, { initialVersion, idKey });

  function view(page) {
    return paginate(store.get().order, page, pageSize);
  }

  // 同页拖拽：fromLocal/toLocal 是该页内的 0-based 局部下标。
  // 页内偏移对源和目标相同，所以平移到全局坐标后修正规则与页内完全一致。
  function commitPageDrag({ page, fromLocal, toLocal, placement = 'before', baseVersion }) {
    const state = store.get();
    const total = state.order.length;
    let from = fromLocal;
    let anchor = toLocal;
    if (isActuallyPaginated(total, pageSize)) {
      from = localToGlobalIndex(page, fromLocal, pageSize);
      anchor = localToGlobalIndex(page, toLocal, pageSize);
    }
    const planned = applyTargetMove(state.order, from, anchor, { placement });
    if (!planned.ok) return planned;
    return store.commitOrder({ order: planned.items, baseVersion });
  }

  // 跨页拖拽：源页/目标页局部坐标 → moveAcrossPages 全局重算 → 整份全局顺序提交。
  function commitCrossPageDrag(input) {
    const state = store.get();
    const planned = moveAcrossPages(state.order, { pageSize, crossPage, ...input });
    if (!planned.ok) return planned;
    return store.commitOrder({ order: planned.items, baseVersion: input.baseVersion });
  }

  return { store, view, pageSize, crossPage, commitPageDrag, commitCrossPageDrag, signal: commitResultSignal };
}
