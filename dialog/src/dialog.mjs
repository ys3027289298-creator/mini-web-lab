
// 对话框：单阻塞层、栈顶关闭、焦点跟随、危险确认、服务端校验、确定性重放。
//
// 事故链：删除确认盖在未保存提示之上 → 点「删除确认」实际命中下层的「放弃」
// → 关闭请求带着下层标识打到服务端 → 服务端按标识执行，没有和栈顶比对
// → 四百多条记录被删，其中三十多条从备份里也捞不回来。
//
// 三个判据都很便宜：打开时比较栈是否为空；关闭时比较待关标识与栈顶；
// 服务端执行前再比一次同样的字符串。误拒的代价是用户多点一次，
// 漏判的代价是整层内容被清掉。

export const METRICS = Object.freeze({
  blockingLayers: 1,        // 同一时刻只允许一个阻塞式弹层
  openRule: 'stack_empty',  // 打开阻塞层的判据：当前栈是否为空
  closeRule: 'top_only',    // 关闭的判据：待关标识必须等于栈顶
  focus: 'follow_stack',    // 焦点跟着栈走，关闭还给打开时记下的打开者
  dangerTone: 'distinct',   // 确认/取消颜色必须不同
  serverCheck: 'string_compare', // 服务端执行前的判据是一次字符串比较
  misclickFactor: 0.1,      // 颜色 + 文案分开后，同层误点压到原来的 1/10
  tolerance: 0.2,
});

// 引用是否还接得住焦点。字符串标识视为有效；元素对象检查连接、禁用、隐藏、tabIndex。
// 打开者失效时返回 null，调用方应放弃聚焦，否则浏览器会把焦点重置到页面开头。
export function canReceiveFocus(ref) {
  if (ref == null) return false;
  if (typeof ref === 'string') return true;
  if (ref.connected === false) return false;
  if (ref.disabled || ref.hidden) return false;
  if (ref.tabIndex !== undefined && ref.tabIndex < 0) return false;
  return true;
}

// 打开：阻塞层要求当前栈为空。这比「后开的盖前面」更早地挡住事故：
// 未保存提示还在栈里时，删除确认根本没有机会打开。
// 非阻塞浮层（toast 之类）不参与这条约束，也不抢焦点。
export function open(state, id, { opener = null, focus = null, blocking = true, action = null } = {}) {
  if (state.some((l) => l.id === id)) {
    return { ok: false, dup: true, reason: 'exists', stack: state };
  }
  if (blocking && state.length > 0) {
    return {
      ok: false,
      dup: false,
      reason: 'stack_not_empty',
      stack: state,
      topId: state[state.length - 1].id,
    };
  }
  const layer = { id, at: state.length, blocking, opener, focus, action };
  const next = [...state, layer];
  return {
    ok: true,
    dup: false,
    reason: 'opened',
    stack: next,
    layer,
    // 打开即把焦点交给本层的初始焦点，默认标记为对话框自身
    focus: focus ?? (blocking ? 'dialog' : null),
  };
}

// 关闭：只有待关标识等于栈顶才允许。不相等就拒绝，栈原样返回——
// 拒绝的成本是一次点击，按标识硬删会把下层内容一起清掉。
// 关闭后焦点还给打开时记下的 opener；下面还有阻塞层时，焦点回到那层。
export function close(state, id) {
  const top = state[state.length - 1];
  if (!top) {
    return { ok: false, reason: 'empty', stack: state, focus: null, topId: null };
  }
  if (top.id !== id) {
    return { ok: false, reason: 'not_top', stack: state, focus: null, topId: top.id };
  }
  const next = state.slice(0, -1);
  const below = next[next.length - 1];
  if (below && below.blocking !== false) {
    return {
      ok: true,
      reason: 'restore_layer',
      stack: next,
      focus: below.focus ?? 'dialog',
      topId: below.id,
    };
  }
  if (!top.opener) {
    return { ok: true, reason: 'no_opener', stack: next, focus: null, topId: below?.id ?? null };
  }
  if (!canReceiveFocus(top.opener)) {
    return { ok: true, reason: 'opener_gone', stack: next, focus: null, topId: below?.id ?? null };
  }
  return { ok: true, reason: 'restore_opener', stack: next, focus: top.opener, topId: below?.id ?? null };
}

// 当前焦点：跟着栈走，取最上面那个阻塞层的初始焦点；
// 没有阻塞层时焦点留在触发点，非阻塞浮层不抢焦。
export function focus(state, triggerId) {
  const blocking = [...state].reverse().find((l) => l.blocking !== false);
  if (blocking) return { at: blocking.focus ?? 'dialog', layer: blocking.id };
  return { at: triggerId ?? null, layer: null };
}

// 遮罩：只有最上层的阻塞层显示遮罩，下层不显示
export function masks(state) {
  return state.map((s, i) => ({ id: s.id, mask: i === state.length - 1 && s.blocking !== false }));
}

// ---- 危险操作确认：颜色、文案、默认动作 ----

const GENERIC_LABELS = new Set(['确认', '确定', '取消', '关闭', '是', '否', '继续', '好的']);

function normalizeLabel(label) {
  return String(label ?? '').replace(/\s+/g, '');
}

// 危险确认的按钮规格：确认用 danger 色，取消用 neutral 色；
// 文案必须说出动作或后果（默认「删除 N 条」对「保留」），
// 默认动作与初始焦点都落在取消上，Enter 不会误触删除。
export function confirmSpec(options = {}) {
  const destructive = options.destructive ?? options.danger ?? false;
  const action = options.action ?? 'delete';
  const verb = options.verb ?? (action === 'delete' ? '删除' : action);
  const count = options.count ?? null;
  const confirmLabel = options.confirmLabel
    ?? (destructive ? (count == null ? verb : `${verb} ${count} 条`) : '确认');
  const cancelLabel = options.cancelLabel ?? (destructive ? '保留' : '取消');
  return {
    destructive,
    confirm: { label: confirmLabel, tone: destructive ? 'danger' : 'primary', role: 'confirm' },
    cancel: { label: cancelLabel, tone: 'neutral', role: 'cancel' },
    defaultAction: 'cancel',
    initialFocus: 'cancel',
  };
}

// 检查一份确认规格是否分得开：颜色相同、文案相同/包含、危险操作却用主色、
// 或把 Enter 默认交给确认按钮，都会在误点那一刻失效。
export function auditConfirm(spec) {
  const issues = [];
  const confirm = spec?.confirm;
  const cancel = spec?.cancel;
  if (!confirm || !cancel) {
    issues.push('missing_action');
    return issues;
  }
  const destructive = spec.destructive ?? spec.danger ?? false;
  if (confirm.tone === cancel.tone) issues.push('same_tone');
  if (destructive && confirm.tone !== 'danger') issues.push('missing_danger_tone');
  if (destructive && cancel.tone === 'danger') issues.push('cancel_danger_tone');

  const a = normalizeLabel(confirm.label);
  const b = normalizeLabel(cancel.label);
  if (!a || !b || a === b || a.includes(b) || b.includes(a)) {
    issues.push('ambiguous_labels');
  }
  // 「确认 / 取消」这种代词式文案在误点瞬间分不开：危险操作要说出动作或后果
  if (destructive && GENERIC_LABELS.has(a) && GENERIC_LABELS.has(b)) {
    if (!issues.includes('ambiguous_labels')) issues.push('ambiguous_labels');
  }
  if (destructive && spec.defaultAction !== 'cancel') issues.push('unsafe_default');
  if (destructive && spec.initialFocus !== 'cancel') issues.push('focus_on_danger');
  return issues;
}

// ---- 服务端执行前再比一次栈顶 ----

// 判据只有一行：请求标识 === 栈顶标识。不相等就不执行；
// 拒绝的成本是一次重试，漏判的成本是整层记录。
export function authorizeAction({ topId, requestId, confirmed = true } = {}) {
  if (topId == null) return { ok: false, reason: 'no_open_layer' };
  if (requestId == null) return { ok: false, reason: 'missing_id' };
  if (requestId !== topId) return { ok: false, reason: 'not_top' };
  if (!confirmed) return { ok: false, reason: 'unconfirmed' };
  return { ok: true, reason: 'top_match' };
}

// 删除执行：标识与栈顶不一致时一行都不删，并在日志里留一条拒绝记录。
// 删除成功时同样留日志，便于从备份恢复时核对。
export function executeDelete({
  topId,
  requestId,
  confirmed = false,
  rows = [],
  action = 'delete',
  expectedAction = 'delete',
  log = [],
} = {}) {
  const verdict = authorizeAction({ topId, requestId, confirmed });
  if (verdict.ok && action !== expectedAction) {
    const entry = { requestId, topId, action, ok: false, reason: 'wrong_action', deleted: 0, at: log.length };
    log.push(entry);
    return { ok: false, reason: 'wrong_action', deleted: 0, rows, log, entry };
  }
  if (!verdict.ok) {
    const entry = { requestId, topId, action, ok: false, reason: verdict.reason, deleted: 0, at: log.length };
    log.push(entry);
    return { ok: false, reason: verdict.reason, deleted: 0, rows, log, entry };
  }
  const deleted = rows.length;
  const entry = { requestId, topId, action, ok: true, reason: 'top_match', deleted, at: log.length };
  log.push(entry);
  return { ok: true, reason: 'top_match', deleted, rows: [], log, entry };
}

// ---- 确定性重放：同一份点击跑两遍给同样的动作 ----

function refId(ref) {
  if (ref == null) return null;
  return typeof ref === 'string' ? ref : ref.id ?? null;
}

// 事件：{ type: 'open', id, options } / { type: 'close', id } / { type: 'click', layerId, action }
// 纯函数，不藏模块状态。点击的标识不在栈顶时不执行任何动作——
// 确认框的标识必须跟着栈走，否则同一份点击两次会给出不同的删除。
export function replay(events) {
  let stack = [];
  const trace = [];
  for (const ev of events) {
    if (ev.type === 'open') {
      const r = open(stack, ev.id, ev.options ?? {});
      stack = r.stack;
      trace.push({
        step: trace.length,
        type: 'open',
        id: ev.id,
        ok: r.ok,
        reason: r.reason ?? 'opened',
        topId: stack[stack.length - 1]?.id ?? null,
        focus: refId(r.focus),
      });
    } else if (ev.type === 'close') {
      const r = close(stack, ev.id);
      stack = r.stack;
      trace.push({
        step: trace.length,
        type: 'close',
        id: ev.id,
        ok: r.ok,
        reason: r.reason,
        topId: r.topId ?? null,
        focus: refId(r.focus),
      });
    } else if (ev.type === 'click') {
      const top = stack[stack.length - 1];
      const ok = !!top && top.id === ev.layerId;
      trace.push({
        step: trace.length,
        type: 'click',
        layerId: ev.layerId,
        action: ev.action,
        ok,
        reason: ok ? 'top_match' : 'not_top',
        executed: ok ? ev.action : null,
        topId: top?.id ?? null,
      });
    } else {
      trace.push({ step: trace.length, type: ev.type ?? 'unknown', ok: false, reason: 'unknown_event' });
    }
  }
  return trace;
}

// ---- 量化 ----

// 期望周损失 = 单次误删的记录数 × 每周触发概率
export function expectedWeeklyLoss({ recordsPerMisdelete, probabilityPerWeek } = {}) {
  const records = Number(recordsPerMisdelete);
  const probability = Number(probabilityPerWeek);
  if (!Number.isFinite(records) || !Number.isFinite(probability) || records < 0 || probability < 0) {
    throw new TypeError('recordsPerMisdelete 与 probabilityPerWeek 必须是非负数');
  }
  return Math.round(records * probability * 10) / 10;
}
