
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  METRICS,
  auditConfirm,
  authorizeAction,
  canReceiveFocus,
  close,
  confirmSpec,
  executeDelete,
  expectedWeeklyLoss,
  focus,
  masks,
  open,
  replay,
} from '../src/dialog.mjs';

const el = (id, extra = {}) => ({ id, connected: true, tabIndex: 0, ...extra });
const stackOf = (...layers) => layers;

// ---- 打开：单阻塞层 ----

test('空栈打开阻塞层成功，焦点进入对话框', () => {
  const r = open([], 'confirm-delete');
  assert.equal(r.ok, true);
  assert.equal(r.stack.length, 1);
  assert.equal(r.focus, 'dialog');
});
test('已有阻塞层时第二个阻塞层打不开', () => {
  const r = open(stackOf({ id: 'unsaved', blocking: true }), 'confirm-delete');
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'stack_not_empty');
  assert.equal(r.topId, 'unsaved');
  // 栈原样返回，没有偷偷把新层塞进去
  assert.equal(r.stack.length, 1);
  assert.equal(r.stack[0].id, 'unsaved');
});
test('判据是当前栈是否为空，与标识是否不同无关', () => {
  const state = stackOf({ id: 'a', blocking: true });
  assert.equal(open(state, 'b').reason, 'stack_not_empty');
});
test('同层重复打开被拒', () => {
  assert.equal(open([{ id: 'a' }], 'a').dup, true);
  assert.equal(open([{ id: 'a' }], 'a').reason, 'exists');
});
test('非阻塞浮层可以在阻塞层之上打开且不抢焦点', () => {
  const r = open([{ id: 'a', blocking: true }], 'toast', { blocking: false });
  assert.equal(r.ok, true);
  assert.equal(r.focus, null);
  assert.equal(r.stack.length, 2);
});
test('打开时记下 opener 与初始焦点', () => {
  const trigger = el('delete-btn');
  const r = open([], 'confirm', { opener: trigger, focus: 'cancel-btn' });
  assert.equal(r.layer.opener, trigger);
  assert.equal(r.focus, 'cancel-btn');
});

// ---- 关闭：只允许栈顶 ----

test('待关标识等于栈顶才关得掉', () => {
  const r = close([{ id: 'a' }, { id: 'b' }], 'b');
  assert.equal(r.ok, true);
  assert.deepEqual(r.stack.map((x) => x.id), ['a']);
});
test('待关标识不是栈顶就拒绝，栈不变', () => {
  const state = [{ id: 'a' }, { id: 'b' }];
  const r = close(state, 'a');
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'not_top');
  assert.equal(r.topId, 'b');
  assert.deepEqual(r.stack.map((x) => x.id), ['a', 'b']);
  // 原数组没有被就地修改
  assert.deepEqual(state.map((x) => x.id), ['a', 'b']);
});
test('事故复现：删除确认在下、未保存提示在上，点删除确认关的是下层 → 拒绝', () => {
  // 按旧实现（允许任意层）会 slice 掉下层，把上层的未保存内容一起清掉
  const state = [
    { id: 'unsaved-prompt', blocking: true },
    { id: 'delete-confirm', blocking: true },
  ];
  const r = close(state, 'unsaved-prompt');
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'not_top');
  // 拒绝后两层都还在，用户面前仍是那个待处理的未保存提示
  assert.equal(r.stack.length, 2);
});
test('空栈关闭返回 empty', () => {
  const r = close([], 'a');
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'empty');
});
test('关最上层后焦点还给打开时记下的 opener', () => {
  const trigger = el('delete-btn');
  const r = close([{ id: 'confirm', opener: trigger }], 'confirm');
  assert.equal(r.reason, 'restore_opener');
  assert.equal(r.focus, trigger);
});
test('关闭后焦点落点由打开时记下的引用定出，不是由当前点击的坐标定出', () => {
  const trigger = el('delete-btn');
  const clickedMask = el('mask');
  const r = close([{ id: 'confirm', opener: trigger }], 'confirm');
  assert.equal(r.focus, trigger);
  assert.notEqual(r.focus, clickedMask);
});
test('打开者已被移除时不聚焦', () => {
  const r = close([{ id: 'd', opener: el('gone', { connected: false }) }], 'd');
  assert.equal(r.reason, 'opener_gone');
  assert.equal(r.focus, null);
});
test('没有记下 opener 时关闭成功但不聚焦', () => {
  const r = close([{ id: 'd' }], 'd');
  assert.equal(r.reason, 'no_opener');
  assert.equal(r.focus, null);
});
test('下面还有阻塞层时焦点回到那层，不回下面的触发点', () => {
  const below = { id: 'outer', blocking: true, focus: 'outer-field' };
  const r = close([below, { id: 'inner', opener: el('inner-btn') }], 'inner');
  assert.equal(r.reason, 'restore_layer');
  assert.equal(r.focus, 'outer-field');
  assert.equal(r.topId, 'outer');
});

// ---- 焦点跟着栈 ----

test('有阻塞层时焦点在栈顶那层', () => {
  const r = focus([{ id: 'a', blocking: true }], 'btn');
  assert.equal(r.at, 'dialog');
  assert.equal(r.layer, 'a');
});
test('栈顶有指定初始焦点时跟到那个元素', () => {
  const r = focus([{ id: 'a', focus: 'first-field' }], 'btn');
  assert.equal(r.at, 'first-field');
});
test('没有阻塞层时焦点回触发点', () => {
  assert.equal(focus([], 'btn').at, 'btn');
});
test('非阻塞浮层不抢焦', () => {
  const r = focus([{ id: 'toast', blocking: false, focus: 'toast-body' }], 'btn');
  assert.equal(r.at, 'btn');
  assert.equal(r.layer, null);
});
test('canReceiveFocus 判定各状态', () => {
  assert.equal(canReceiveFocus('btn'), true);
  assert.equal(canReceiveFocus(el('a')), true);
  assert.equal(canReceiveFocus(null), false);
  assert.equal(canReceiveFocus(el('b', { connected: false })), false);
  assert.equal(canReceiveFocus(el('c', { disabled: true })), false);
  assert.equal(canReceiveFocus(el('d', { hidden: true })), false);
  assert.equal(canReceiveFocus(el('e', { tabIndex: -1 })), false);
});

// ---- 遮罩 ----

test('只有最上层阻塞层有遮罩', () => {
  const r = masks([{ id: 'a' }, { id: 'b' }]);
  assert.equal(r[0].mask, false);
  assert.equal(r[1].mask, true);
});

// ---- 危险确认的颜色与文案 ----

test('危险确认：确认用 danger 色、取消用中性色、默认动作是取消', () => {
  const spec = confirmSpec({ destructive: true, count: 437 });
  assert.equal(spec.confirm.tone, 'danger');
  assert.equal(spec.cancel.tone, 'neutral');
  assert.equal(spec.confirm.label, '删除 437 条');
  assert.equal(spec.cancel.label, '保留');
  assert.equal(spec.defaultAction, 'cancel');
  assert.equal(spec.initialFocus, 'cancel');
  assert.deepEqual(auditConfirm(spec), []);
});
test('颜色相同被判为问题', () => {
  const spec = confirmSpec({ destructive: true, count: 12 });
  spec.cancel.tone = 'danger';
  assert.ok(auditConfirm(spec).includes('same_tone'));
  assert.ok(auditConfirm(spec).includes('cancel_danger_tone'));
});
test('危险操作确认按钮不是 danger 色被判为问题', () => {
  const spec = confirmSpec({ destructive: true, count: 12 });
  spec.confirm.tone = 'primary';
  assert.ok(auditConfirm(spec).includes('missing_danger_tone'));
});
test('两个按钮同名被判为问题', () => {
  const spec = confirmSpec({ destructive: true, count: 12 });
  spec.cancel.label = spec.confirm.label;
  assert.ok(auditConfirm(spec).includes('ambiguous_labels'));
});
test('两个按钮文案互相包含被判为问题', () => {
  const spec = confirmSpec({ destructive: true, count: 12 });
  spec.confirm.label = '删除';
  spec.cancel.label = '删除保留';
  assert.ok(auditConfirm(spec).includes('ambiguous_labels'));
});
test('危险操作只写「确认 / 取消」分不开，被判为问题', () => {
  const spec = confirmSpec({ destructive: true });
  spec.confirm.label = '确认';
  spec.cancel.label = '取消';
  assert.ok(auditConfirm(spec).includes('ambiguous_labels'));
});
test('默认动作不是取消被判为问题', () => {
  const spec = confirmSpec({ destructive: true, count: 12 });
  spec.defaultAction = 'confirm';
  assert.ok(auditConfirm(spec).includes('unsafe_default'));
});
test('初始焦点落在删除按钮被判为问题', () => {
  const spec = confirmSpec({ destructive: true, count: 12 });
  spec.initialFocus = 'confirm';
  assert.ok(auditConfirm(spec).includes('focus_on_danger'));
});
test('非危险确认用主色、文案「确认 / 取消」，不报问题', () => {
  const spec = confirmSpec({ destructive: false });
  assert.equal(spec.confirm.tone, 'primary');
  assert.deepEqual(auditConfirm(spec), []);
});
test('颜色区分把同层误点压到原来的十分之一', () => {
  assert.equal(METRICS.misclickFactor, 0.1);
});

// ---- 服务端执行前的栈顶比对 ----

test('请求标识与栈顶一致才执行', () => {
  assert.equal(authorizeAction({ topId: 'confirm-delete', requestId: 'confirm-delete' }).ok, true);
});
test('请求标识不是栈顶时拒绝', () => {
  const r = authorizeAction({ topId: 'delete-confirm', requestId: 'unsaved-prompt' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'not_top');
});
test('没有打开中的层时拒绝', () => {
  assert.equal(authorizeAction({ topId: null, requestId: 'x' }).reason, 'no_open_layer');
});
test('缺标识时拒绝', () => {
  assert.equal(authorizeAction({ topId: 'x', requestId: null }).reason, 'missing_id');
});
test('未确认时拒绝', () => {
  assert.equal(authorizeAction({ topId: 'x', requestId: 'x', confirmed: false }).reason, 'unconfirmed');
});
test('错层的删除请求一行记录都不删，并留拒绝日志', () => {
  const rows = Array.from({ length: 437 }, (_, i) => ({ id: i + 1 }));
  const log = [];
  const r = executeDelete({ topId: 'unsaved-prompt', requestId: 'delete-confirm', confirmed: true, rows, log });
  assert.equal(r.ok, false);
  assert.equal(r.deleted, 0);
  assert.equal(r.rows.length, 437);
  assert.equal(log.length, 1);
  assert.equal(log[0].ok, false);
  assert.equal(log[0].reason, 'not_top');
  assert.equal(log[0].deleted, 0);
});
test('栈顶匹配的删除执行并记日志', () => {
  const rows = Array.from({ length: 437 }, (_, i) => ({ id: i + 1 }));
  const log = [];
  const r = executeDelete({ topId: 'delete-confirm', requestId: 'delete-confirm', confirmed: true, rows, log });
  assert.equal(r.ok, true);
  assert.equal(r.deleted, 437);
  assert.equal(r.rows.length, 0);
  assert.equal(log[0].deleted, 437);
  assert.equal(log[0].ok, true);
});
test('动作与确认框对应的动作不一致时拒绝', () => {
  const log = [];
  const r = executeDelete({
    topId: 'delete-confirm',
    requestId: 'delete-confirm',
    confirmed: true,
    rows: [{ id: 1 }, { id: 2 }],
    action: 'discard',
    log,
  });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'wrong_action');
  assert.equal(r.deleted, 0);
});
test('未确认的删除请求不执行', () => {
  const rows = [{ id: 1 }];
  const r = executeDelete({ topId: 'a', requestId: 'a', confirmed: false, rows, log: [] });
  assert.equal(r.reason, 'unconfirmed');
  assert.equal(r.deleted, 0);
  assert.equal(r.rows.length, 1);
});

// ---- 确定性重放 ----

test('同一份点击跑两遍给同样的删除动作', () => {
  const events = [
    { type: 'open', id: 'delete-confirm', options: { action: 'delete' } },
    { type: 'click', layerId: 'delete-confirm', action: 'delete' },
  ];
  const run1 = replay(events);
  const run2 = replay(events);
  assert.deepEqual(run1, run2);
  assert.equal(run1[1].executed, 'delete');
  assert.equal(run1[1].ok, true);
});
test('点击下层确认框标识时不执行任何动作', () => {
  // 只有删除确认打开了；点击携带的是未保存提示的标识
  const events = [
    { type: 'open', id: 'delete-confirm' },
    { type: 'click', layerId: 'unsaved-prompt', action: 'discard' },
  ];
  const trace = replay(events);
  assert.equal(trace[1].ok, false);
  assert.equal(trace[1].reason, 'not_top');
  assert.equal(trace[1].executed, null);
  assert.equal(trace[1].topId, 'delete-confirm');
});
test('重放里被拒的打开不改变栈顶', () => {
  const events = [
    { type: 'open', id: 'delete-confirm' },
    { type: 'open', id: 'unsaved-prompt' },
    { type: 'click', layerId: 'delete-confirm', action: 'delete' },
  ];
  const trace = replay(events);
  assert.equal(trace[1].ok, false);
  assert.equal(trace[1].reason, 'stack_not_empty');
  assert.equal(trace[2].topId, 'delete-confirm');
  assert.equal(trace[2].executed, 'delete');
});
test('重放关闭后焦点回到打开者', () => {
  const a = el('a-btn');
  const b = el('b-btn');
  const events = [
    { type: 'open', id: 'a', options: { opener: a } },
    { type: 'close', id: 'a' },
  ];
  const trace = replay(events);
  assert.deepEqual(trace.map((t) => t.focus), ['dialog', 'a-btn']);
});
test('重放关下层被拒，顶层仍在', () => {
  const events = [
    { type: 'open', id: 'delete-confirm' },
    { type: 'close', id: 'unsaved-prompt' },
  ];
  const trace = replay(events);
  assert.equal(trace[1].ok, false);
  assert.equal(trace[1].reason, 'not_top');
  assert.equal(trace[1].topId, 'delete-confirm');
});
test('未知事件不产生动作', () => {
  const trace = replay([{ type: 'open', id: 'a' }, { type: 'drop', id: 'a' }]);
  assert.equal(trace[1].ok, false);
  assert.equal(trace[1].reason, 'unknown_event');
});

// ---- 量化：期望周损失 ----

test('单次误删 437 条、每周触发 0.04 次，期望损失按 437 × 0.04 算', () => {
  assert.equal(expectedWeeklyLoss({ recordsPerMisdelete: 437, probabilityPerWeek: 0.04 }), 17.5);
});
test('概率为 0 时期望损失为 0', () => {
  assert.equal(expectedWeeklyLoss({ recordsPerMisdelete: 437, probabilityPerWeek: 0 }), 0);
});
test('非法输入抛错', () => {
  assert.throws(() => expectedWeeklyLoss({ recordsPerMisdelete: -1, probabilityPerWeek: 0.1 }), TypeError);
  assert.throws(() => expectedWeeklyLoss({ recordsPerMisdelete: 1, probabilityPerWeek: Number.NaN }), TypeError);
});

// ---- 结论常量 ----

test('结论常量固定', () => {
  assert.equal(METRICS.blockingLayers, 1);
  assert.equal(METRICS.openRule, 'stack_empty');
  assert.equal(METRICS.closeRule, 'top_only');
  assert.equal(METRICS.focus, 'follow_stack');
  assert.equal(METRICS.dangerTone, 'distinct');
  assert.equal(METRICS.serverCheck, 'string_compare');
  assert.equal(METRICS.tolerance, 0.2);
});
