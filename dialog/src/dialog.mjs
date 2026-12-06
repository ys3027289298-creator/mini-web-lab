
// 弹层焦点管理：打开者焦点栈、按关闭意图定落点、异步提示不抢焦、方案取舍

// 取消类关闭：遮罩点击、Esc、显式 cancel。这些都意味着「放弃」，焦点回触发点
export const CANCEL_REASONS = Object.freeze(['mask', 'esc', 'cancel', 'backdrop']);
// 确认类关闭：confirm/save/submit。焦点交给业务指定的下一步
export const CONFIRM_REASONS = Object.freeze(['confirm', 'save', 'submit', 'ok']);

// 元素是否还接得住焦点：被移除/禁用/隐藏时聚焦会被浏览器重置到页面开头
export function canReceiveFocus(el) {
  if (!el || el.connected === false) return false;
  if (el.disabled || el.hidden) return false;
  if (el.tabIndex !== undefined && el.tabIndex < 0) return false;
  return true;
}

// 焦点栈：每一层弹层打开时记录自己的打开者，关闭时弹一层。
// 嵌套弹层各自独立记账，关闭后的焦点等于打开前的焦点。
export function createFocusStack() {
  const stack = [];
  return {
    // opener：触发本层的元素（关闭时的默认落点）；initial：进入本层后要聚焦的元素
    open(layerId, opener, { initial = layerId } = {}) {
      if (stack.some((f) => f.layerId === layerId)) return { ok: false, reason: 'exists' };
      stack.push({ layerId, opener, initial });
      return { ok: true, focus: initial };
    },
    // 只能关最上层，和 modal 层叠规则一致：下层不能突然变成可交互
    close(layerId) {
      const top = stack[stack.length - 1];
      if (!top) return { ok: false, reason: 'empty' };
      if (top.layerId !== layerId) return { ok: false, reason: 'not_top' };
      stack.pop();
      if (!canReceiveFocus(top.opener)) {
        return { ok: true, target: null, reason: 'opener_gone' };
      }
      return { ok: true, target: top.opener, reason: 'restore_opener' };
    },
    // 栈顶要聚焦的元素
    current() { return top0(stack)?.initial ?? null; },
    top() { return top0(stack)?.layerId ?? null; },
    get depth() { return stack.length; },
    // 给重放用的只读快照，引用不可被外部改掉
    snapshot() { return stack.map((f) => ({ ...f })); },
  };
}
function top0(stack) { return stack.length ? stack[stack.length - 1] : null; }

// 关闭意图决定焦点落点：
// 取消（遮罩/Esc/cancel）→ 回打开者，即触发点，而不是「最后点击的位置」；
// 确认（confirm/save/...）→ 去业务给出的下一步，没有下一步才退回打开者。
// opener 已失效时返回 null，调用方应放弃聚焦，避免焦点被浏览器重置到页面开头。
export function resolveCloseTarget({ reason, opener, next = null }) {
  if (CONFIRM_REASONS.includes(reason)) {
    if (next && canReceiveFocus(next)) return { target: next, intent: 'confirm' };
    if (canReceiveFocus(opener)) return { target: opener, intent: 'confirm_fallback' };
    return { target: null, intent: 'confirm_no_target' };
  }
  const intent = CANCEL_REASONS.includes(reason) ? 'cancel' : 'unknown';
  if (!canReceiveFocus(opener)) return { target: null, intent };
  return { target: opener, intent };
}

// 异步提示的焦点策略：提示出现时默认不抢焦。
// 请求回来时焦点多半已回到原按钮，抢焦会打断用户的 Tab 节奏。
// 只有紧急提示（出错、会话失效等）才允许聚焦，读屏策略同步变化。
export function toastFocusPolicy({ urgent = false, role = 'status' } = {}) {
  if (urgent) {
    return { focus: true, ariaLive: 'assertive', role: 'alert' };
  }
  // 非紧急：读屏照样播报（aria-live=polite），但焦点留在原处
  return { focus: false, ariaLive: 'polite', role };
}

// 三个量化结论，误差容差两成（±20%）
export const METRICS = Object.freeze({
  // 记录粒度：每一层弹层记一条（打开者 + 初始焦点），不是全局只记一个
  recordGranularity: 'per_layer',
  // 关闭判定：原因分成取消/确认两族，落点由意图定，不由点击坐标定
  closeDecision: 'intent_based',
  // 提示焦点策略：由「是否紧急」定，默认不抢焦
  toastFocus: 'urgency_gated',
  tolerance: 0.2,
});

// 方案取舍：手动焦点栈 vs 浏览器原生 <dialog>。
// 两个维度各算一次：可控性（越高越好）、实现成本（越低越好，按 10-成本 折算）。
// score = 可控性 * 可控权重 + (10 - 实现成本) * 成本权重，分数高者优先。
// 分差在容差（默认两成）内视为并列，按 deterministic 次序返回，保证可重放。
export function rankStrategies(weights = {}) {
  const wControl = weights.control ?? 0.6;
  const wCost = weights.cost ?? 0.4;
  const strategies = [
    {
      id: 'manual_stack',
      label: '手动焦点栈',
      control: 9, // 嵌套、意图落点、异步提示策略全都自己说了算
      cost: 5,    // 要自己写栈和恢复，成本中等
      note: '灵活：每一层独立记账，关闭意图与提示抢焦都可定制',
    },
    {
      id: 'native_dialog',
      label: '原生 <dialog>',
      control: 4, // showModal 自带焦点陷阱与关闭恢复，但意图落点/提示策略改不动
      cost: 3,    // 内置行为开箱即用
      note: '省事：内置焦点行为，但样式受限，确认类落点难以接管',
    },
  ];
  const scored = strategies.map((s) => ({
    ...s,
    score: round1(s.control * wControl + (10 - s.cost) * wCost),
  }));
  const [a, b] = scored;
  const gap = Math.abs(a.score - b.score);
  // 两成容差：分差不足最高分的 20% 就不算拉开差距
  const tied = gap <= Math.max(a.score, b.score) * (weights.tolerance ?? METRICS.tolerance);
  scored.sort((x, y) => (y.score - x.score) || x.id.localeCompare(y.id));
  return { ranked: scored, tied, winner: scored[0].id, gap: round1(gap) };
}
function round1(n) { return Math.round(n * 10) / 10; }

// 确定性重放：同一串开关弹层事件跑两遍，必须得到同样的焦点位置。
// 事件：{ type: 'open', layerId, opener, initial? } / { type: 'close', layerId, reason, next? }
// 返回每一步之后的实际焦点，纯函数，无隐藏状态。
export function replayFocus(events) {
  const stack = createFocusStack();
  const trace = [];
  for (const ev of events) {
    if (ev.type === 'open') {
      const r = stack.open(ev.layerId, ev.opener, { initial: ev.initial ?? ev.layerId });
      trace.push({ step: trace.length, event: ev, focus: r.ok ? r.focus : null, ok: r.ok });
    } else if (ev.type === 'close') {
      const top = stack.snapshot()[stack.depth - 1];
      const popped = stack.close(ev.layerId);
      if (!popped.ok) {
        trace.push({ step: trace.length, event: ev, focus: stack.current(), ok: false });
        continue;
      }
      const decided = resolveCloseTarget({
        reason: ev.reason,
        opener: top?.opener ?? null,
        next: ev.next ?? null,
      });
      trace.push({ step: trace.length, event: ev, focus: decided.target, ok: true, intent: decided.intent });
    }
  }
  return trace;
}
