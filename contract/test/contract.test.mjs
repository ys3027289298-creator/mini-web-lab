
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultOpen,
  createView,
  markExpanded,
  canAgree,
  consentState,
  headerAria,
  panelAria,
  enterPrint,
  exitPrint,
  evaluatePolicy,
  comparePolicies,
  choosePolicy,
  WORDS_PER_MINUTE,
} from '../src/contract.mjs';

// 纠纷场景：违约金条款排在第八位，前端原来除第一节外全默认收起
const sections = Array.from({ length: 8 }, (_, i) => ({
  id: 'sec-' + (i + 1),
  words: 500,
}));
const KEY = ['sec-8']; // 法务清单：违约金是关键条款

test('第一节保底展开', () => {
  assert.deepEqual(defaultOpen(sections, []), ['sec-1']);
});
test('清单内关键条款默认展开', () => {
  assert.deepEqual(defaultOpen(sections, KEY), ['sec-1', 'sec-8']);
});
test('默认展开节数等于清单条目数（清单含第一节时）', () => {
  const key = ['sec-1', 'sec-8'];
  assert.equal(defaultOpen(sections, key).length, key.length);
});
test('清单里的失效条款 id 不产生幽灵节', () => {
  assert.deepEqual(defaultOpen(sections, ['sec-99']), ['sec-1']);
});
test('条款表带来版本号与必读集合', () => {
  const v = createView(sections, { version: 'v3.1', keyClauseIds: KEY });
  assert.equal(v.version, 'v3.1');
  assert.deepEqual(v.requiredIds, ['sec-8']);
});
test('同一份合同重放得到同一份必读集合', () => {
  const a = createView(sections, { version: 'v3.1', keyClauseIds: KEY });
  const b = createView(sections, { version: 'v3.1', keyClauseIds: KEY });
  assert.deepEqual(a.requiredIds, b.requiredIds);
  assert.deepEqual(a.open, b.open);
});

test('展开动作记下时间点', () => {
  const p = markExpanded({ seen: {} }, 'sec-8', 1000);
  assert.equal(p.seen['sec-8'], 1000);
});
test('同一节重复展开只留最早一次', () => {
  const p = markExpanded(markExpanded({ seen: {} }, 'sec-8', 1000), 'sec-8', 2000);
  assert.equal(p.seen['sec-8'], 1000);
});
test('没展开过必读节不能同意', () => {
  assert.deepEqual(canAgree({ seen: {} }, ['sec-8']), { ok: false, missing: ['sec-8'] });
});
test('必读节都展开过才放行', () => {
  const p = markExpanded({ seen: {} }, 'sec-8', 1000);
  assert.deepEqual(canAgree(p, ['sec-8']), { ok: true, missing: [] });
});
test('勾选框置底且未读够时禁用', () => {
  const s = consentState({ seen: {} }, ['sec-8']);
  assert.equal(s.placement, 'bottom');
  assert.equal(s.disabled, true);
  assert.deepEqual(s.missing, ['sec-8']);
});
test('读够后勾选框可点', () => {
  const p = markExpanded({ seen: {} }, 'sec-8', 1000);
  assert.equal(consentState(p, ['sec-8']).disabled, false);
});
test('非必读节的展开不冒充门禁', () => {
  const p = markExpanded({ seen: {} }, 'sec-2', 1000);
  assert.equal(canAgree(p, ['sec-8']).ok, false);
});

test('折叠头 aria-expanded 随状态走', () => {
  assert.equal(headerAria('sec-8', ['sec-8'])['aria-expanded'], 'true');
  assert.equal(headerAria('sec-8', [])['aria-expanded'], 'false');
});
test('折叠头关联面板 id', () => {
  assert.equal(headerAria('sec-8', [])['aria-controls'], 'panel-sec-8');
});
test('面板收起时 hidden，展开时不 hidden', () => {
  assert.equal(panelAria('sec-8', [])['hidden'], true);
  assert.equal(panelAria('sec-8', ['sec-8'])['hidden'], false);
});

test('进打印强制展开全部章节并留快照', () => {
  const snap = enterPrint(sections, ['sec-1']);
  assert.deepEqual(snap.previousOpen, ['sec-1']);
  assert.equal(snap.printOpen.length, 8);
});
test('打印结束恢复原状态，原本收起的仍收起', () => {
  const snap = enterPrint(sections, ['sec-1']);
  assert.deepEqual(exitPrint(snap).open, ['sec-1']);
});

test('只加提示语的反例不达标：风险超上限', () => {
  const r = evaluatePolicy('notice-only', sections);
  assert.ok(r.risk > 0.3);
});
test('全部展开无门禁仍有残余风险，分步引导有确认留痕风险更低', () => {
  const rows = Object.fromEntries(comparePolicies(sections).map((r) => [r.policy, r]));
  assert.ok(rows.stepwise.risk < rows['expand-all'].risk);
  assert.ok(rows['expand-all'].risk < rows['notice-only'].risk);
});
test('分步骤多花点击确认时间，全部展开时长更短', () => {
  const rows = Object.fromEntries(comparePolicies(sections).map((r) => [r.policy, r]));
  assert.ok(rows['expand-all'].readingTimeSec < rows.stepwise.readingTimeSec);
});
test('阅读时长按字数换算：4000 字在 300 字/分钟下为 800 秒', () => {
  assert.equal(evaluatePolicy('expand-all', sections).readingTimeSec, (4000 / WORDS_PER_MINUTE) * 60);
});
test('分步引导在阅读时长之外叠加每步确认耗时', () => {
  const r = evaluatePolicy('stepwise', sections, { stepCost: 3 });
  assert.equal(r.readingTimeSec, 800 + 8 * 3);
});
test('默认风险上限下只有分步引导达标，选它', () => {
  assert.equal(choosePolicy(comparePolicies(sections)), 'stepwise');
});
test('上限放宽到 0.5 时全部展开也达标，按时长选更短的全部展开', () => {
  assert.equal(choosePolicy(comparePolicies(sections), { maxRisk: 0.5 }), 'expand-all');
});
test('全部不达标时退回风险最低方案', () => {
  const rows = comparePolicies(sections);
  assert.equal(choosePolicy(rows, { maxRisk: -1 }), 'stepwise');
});
test('未知方案名报错', () => {
  assert.throws(() => evaluatePolicy('nope', sections), /unknown policy/);
});
