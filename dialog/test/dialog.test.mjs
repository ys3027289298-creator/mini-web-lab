
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CANCEL_REASONS,
  CONFIRM_REASONS,
  METRICS,
  canReceiveFocus,
  createFocusStack,
  rankStrategies,
  replayFocus,
  resolveCloseTarget,
  toastFocusPolicy,
} from '../src/dialog.mjs';

const el = (id, extra = {}) => ({ id, connected: true, tabIndex: 0, ...extra });

// ---- 焦点栈：打开记账、关闭弹层 ----

test('打开时焦点移进弹层并记录打开者', () => {
  const s = createFocusStack();
  const btn = el('open-btn');
  const r = s.open('dialog-1', btn);
  assert.equal(r.ok, true);
  assert.equal(r.focus, 'dialog-1');
  assert.equal(s.top(), 'dialog-1');
  assert.equal(s.depth, 1);
});

test('关闭后的焦点等于打开前的焦点', () => {
  const s = createFocusStack();
  const btn = el('open-btn');
  s.open('dialog-1', btn);
  const r = s.close('dialog-1');
  assert.equal(r.ok, true);
  assert.equal(r.target, btn);
  assert.equal(r.reason, 'restore_opener');
});

test('同层重复打开被拒', () => {
  const s = createFocusStack();
  s.open('a', el('b1'));
  assert.equal(s.open('a', el('b2')).reason, 'exists');
});

test('嵌套弹层各记各的打开者，关闭时逐层弹栈', () => {
  const s = createFocusStack();
  const outerBtn = el('outer-btn');
  const innerBtn = el('inner-btn');
  s.open('outer', outerBtn);
  s.open('inner', innerBtn, { initial: 'inner-first-field' });
  assert.equal(s.depth, 2);
  assert.equal(s.close('inner').target, innerBtn);
  assert.equal(s.top(), 'outer');
  assert.equal(s.close('outer').target, outerBtn);
  assert.equal(s.depth, 0);
});

test('只能关最上层', () => {
  const s = createFocusStack();
  s.open('a', el('b1'));
  s.open('b', el('b2'));
  assert.equal(s.close('a').reason, 'not_top');
});

test('空栈关闭返回 empty', () => {
  assert.equal(createFocusStack().close('x').reason, 'empty');
});

test('打开者已从文档移除时不聚焦，避免浏览器重置到页面开头', () => {
  const s = createFocusStack();
  s.open('d', el('gone', { connected: false }));
  const r = s.close('d');
  assert.equal(r.target, null);
  assert.equal(r.reason, 'opener_gone');
});

test('打开者被禁用或隐藏同样接不住焦点', () => {
  const s1 = createFocusStack();
  s1.open('d', el('x', { disabled: true }));
  assert.equal(s1.close('d').reason, 'opener_gone');
  const s2 = createFocusStack();
  s2.open('d', el('y', { hidden: true }));
  assert.equal(s2.close('d').reason, 'opener_gone');
});

test('canReceiveFocus 判定各状态', () => {
  assert.equal(canReceiveFocus(el('a')), true);
  assert.equal(canReceiveFocus(null), false);
  assert.equal(canReceiveFocus(el('b', { connected: false })), false);
  assert.equal(canReceiveFocus(el('c', { tabIndex: -1 })), false);
});

// ---- 关闭意图：取消回起点，确认去下一步 ----

test('遮罩/Esc 关闭属于取消，焦点回触发点', () => {
  const opener = el('trigger');
  for (const reason of CANCEL_REASONS) {
    const r = resolveCloseTarget({ reason, opener });
    assert.equal(r.target, opener);
    assert.equal(r.intent, 'cancel');
  }
});

test('点遮罩关闭不回「最后点击的位置」，只回触发点', () => {
  const opener = el('trigger');
  const lastClicked = el('mask'); // 用户点的是遮罩，遮罩不是要回去的地方
  const r = resolveCloseTarget({ reason: 'mask', opener, lastClicked });
  assert.equal(r.target, opener);
  assert.notEqual(r.target, lastClicked);
});

test('确认类关闭焦点去业务指定的下一步', () => {
  for (const reason of CONFIRM_REASONS) {
    const r = resolveCloseTarget({ reason, opener: el('trigger'), next: el('next-step') });
    assert.equal(r.target.id, 'next-step');
    assert.equal(r.intent, 'confirm');
  }
});

test('确认但没有下一步时退回打开者', () => {
  const opener = el('trigger');
  const r = resolveCloseTarget({ reason: 'confirm', opener, next: null });
  assert.equal(r.target, opener);
  assert.equal(r.intent, 'confirm_fallback');
});

test('确认的下一步已失效时也退回打开者', () => {
  const opener = el('trigger');
  const r = resolveCloseTarget({ reason: 'confirm', opener, next: el('dead', { connected: false }) });
  assert.equal(r.target, opener);
});

test('取消时打开者已失效则放弃聚焦', () => {
  const r = resolveCloseTarget({ reason: 'esc', opener: el('gone', { connected: false }) });
  assert.equal(r.target, null);
});

// ---- 异步提示：默认不抢焦，紧急才抢 ----

test('普通提示读屏播报但不抢焦点', () => {
  const p = toastFocusPolicy({ urgent: false });
  assert.equal(p.focus, false);
  assert.equal(p.ariaLive, 'polite');
});

test('紧急提示才允许抢焦点并用 assertive 播报', () => {
  const p = toastFocusPolicy({ urgent: true });
  assert.equal(p.focus, true);
  assert.equal(p.ariaLive, 'assertive');
  assert.equal(p.role, 'alert');
});

test('提示策略由是否紧急唯一决定，与 role 入参无关', () => {
  assert.equal(toastFocusPolicy({ urgent: false, role: 'status' }).focus, false);
  assert.equal(toastFocusPolicy({ urgent: true, role: 'status' }).focus, true);
});

// ---- 三个量化结论 ----

test('三个结论固定且容差为两成', () => {
  assert.equal(METRICS.recordGranularity, 'per_layer');
  assert.equal(METRICS.closeDecision, 'intent_based');
  assert.equal(METRICS.toastFocus, 'urgency_gated');
  assert.equal(METRICS.tolerance, 0.2);
});

// ---- 方案取舍：可控性与实现成本两维排序 ----

test('默认权重下手动焦点栈胜出且分差超过两成', () => {
  const { ranked, tied, winner, gap } = rankStrategies();
  assert.deepEqual(ranked.map((s) => s.id), ['manual_stack', 'native_dialog']);
  assert.equal(winner, 'manual_stack');
  assert.equal(tied, false);
  const top = ranked[0].score;
  assert.ok(gap > top * METRICS.tolerance, `分差 ${gap} 应超过最高分的两成`);
});

test('权重拉到交叉点附近时分差落在两成容差内，判为并列且次序确定', () => {
  // 手动 9/5、原生 4/3：交叉点在 control 权重 ≈ 0.286，取 0.29 时两者几乎平分
  const r = rankStrategies({ control: 0.29, cost: 0.71 });
  assert.equal(r.ranked.every((s) => typeof s.score === 'number'), true);
  const top = Math.max(...r.ranked.map((s) => s.score));
  assert.ok(r.gap <= top * METRICS.tolerance + 1e-9);
  assert.equal(r.tied, true);
  // 并列也有确定性次序
  assert.equal(r.winner, r.ranked[0].id);
});

// ---- 确定性重放：同串事件两次结果一致 ----

test('同一串开关弹层重放两次给同样的焦点位置', () => {
  const events = [
    { type: 'open', layerId: 'outer', opener: el('btn-a') },
    { type: 'open', layerId: 'inner', opener: el('btn-b'), initial: 'field-1' },
    { type: 'close', layerId: 'inner', reason: 'confirm', next: el('after-save') },
    { type: 'close', layerId: 'outer', reason: 'mask' },
  ];
  const run1 = replayFocus(events);
  const run2 = replayFocus(events);
  assert.deepEqual(run1, run2);
  // 每步焦点位置明确：进外层 → 进内层字段 → 确认去下一步 → 遮罩取消回外层触发点
  const focusId = (t) => (typeof t.focus === 'string' ? t.focus : t.focus?.id ?? null);
  assert.deepEqual(run1.map(focusId), [
    'outer',
    'field-1',
    'after-save',
    'btn-a',
  ]);
});

test('重放嵌套取消序列，焦点逐层回到各自打开者', () => {
  const events = [
    { type: 'open', layerId: 'o', opener: el('o-btn') },
    { type: 'open', layerId: 'i', opener: el('i-btn') },
    { type: 'close', layerId: 'i', reason: 'esc' },
    { type: 'close', layerId: 'o', reason: 'cancel' },
  ];
  const trace = replayFocus(events);
  const focusId = (t) => (typeof t.focus === 'string' ? t.focus : t.focus?.id ?? null);
  assert.deepEqual(trace.map(focusId), ['o', 'i', 'i-btn', 'o-btn']);
});

test('重放里打开者失效的一步焦点为 null，且仍可继续', () => {
  const events = [
    { type: 'open', layerId: 'd', opener: el('dead', { connected: false }) },
    { type: 'close', layerId: 'd', reason: 'mask' },
  ];
  const trace = replayFocus(events);
  assert.equal(trace[1].focus, null);
  assert.equal(trace[1].ok, true);
});

test('重放非法关闭不改变焦点轨迹', () => {
  const events = [
    { type: 'open', layerId: 'a', opener: el('b1') },
    { type: 'open', layerId: 'b', opener: el('b2') },
    { type: 'close', layerId: 'a', reason: 'esc' }, // 不是最上层
  ];
  const trace = replayFocus(events);
  assert.equal(trace[2].ok, false);
  assert.equal(trace[2].focus, 'b');
});
