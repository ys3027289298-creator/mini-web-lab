
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  reason, action, canClear, fits,
  EMPTY_REASONS, isDeleteLastContext, totalCount, isListEmpty, hasActiveFilter,
  decideReason, EMPTY_COPY, LEGACY_GENERIC_COPY, EMPTY_ACTIONS,
  classify, replayReasons, replayClassify, shouldSplitCopy, validateCopyTable,
  EMPTY_TRACK_EVENT, buildEmptyViewEvent, buildEmptyActionEvent, createEmptyTracker,
  churnByReason, guidancePriority,
  PRESENTATION_OPTIONS, rankPresentations, robustPresentationWinner, chooseEmptyPresentation,
} from '../src/empty.mjs';

test('有错误优先报错误', () => {
  assert.equal(reason({ error: true, hasFilter: true }), 'error');
});
test('有筛选且有总量是筛选导致的空', () => {
  assert.equal(reason({ hasFilter: true, totalAll: 10 }), 'filtered');
});
test('有筛选但总量为零是没数据', () => {
  assert.equal(reason({ hasFilter: true, totalAll: 0 }), 'no_match');
});
test('首次访问', () => {
  assert.equal(reason({ firstVisit: true }), 'first');
});
test('默认空', () => {
  assert.equal(reason({}), 'empty');
});
test('错误给重试', () => {
  assert.equal(action('error').kind, 'retry');
});
test('筛选给清除', () => {
  assert.equal(action('filtered').kind, 'clear');
});
test('首次给创建', () => {
  assert.equal(action('first').kind, 'create');
});
test('未知原因有兜底', () => {
  assert.equal(action('x').kind, 'refresh');
});
test('有筛选且有数据才能清除', () => {
  assert.equal(canClear({ hasFilter: true, totalAll: 5 }), true);
});
test('总量为零不能清除', () => {
  assert.equal(canClear({ hasFilter: true, totalAll: 0 }), false);
});
test('短文案放得下', () => {
  assert.equal(fits('短').ok, true);
});
test('长文案放不下', () => {
  assert.equal(fits('很长'.repeat(50)).ok, false);
});
test('行数计算', () => {
  assert.equal(fits('a'.repeat(50), { width: 280, perChar: 14 }).lines, 3);
});

// ===== 完整判定：判据看总量是否为零，不看当前列表是否为空 =====
test('总量为零且非首次：真空，引导去创建', () => {
  const s = classify({ totalAll: 0, items: [] });
  assert.equal(s.reason, EMPTY_REASONS.NO_DATA);
  assert.equal(s.totalAll, 0);
  assert.equal(s.listEmpty, true);
  assert.equal(s.action.kind, 'create');
  assert.equal(s.action.text, '去创建');
  assert.match(s.title, /没有.*内容/);
});

test('首次访问且总量为零：新用户给「创建第一个」', () => {
  const s = classify({ firstVisit: true, totalAll: 0 });
  assert.equal(s.reason, EMPTY_REASONS.FIRST);
  assert.equal(s.action.kind, 'create');
  assert.equal(s.action.text, '创建第一个');
});

test('回归：新用户一个筛选都没设，不再显示调整筛选的文案', () => {
  const s = classify({ firstVisit: true, totalAll: 0 });
  const copy = `${s.title}${s.description}`;
  assert.ok(!copy.includes('筛选'), `新用户文案不该提到筛选：${copy}`);
  assert.notEqual(s.title, LEGACY_GENERIC_COPY);
  assert.ok(![s.title, s.description].includes(LEGACY_GENERIC_COPY));
});

test('总量非零而当前列表空：筛选所致，主动作是清除筛选', () => {
  const s = classify({ hasFilter: true, totalAll: 10, items: [] });
  assert.equal(s.reason, EMPTY_REASONS.FILTERED);
  assert.equal(s.action.kind, 'clear');
  assert.equal(s.action.text, '清除筛选');
  assert.match(s.title, /筛选/);
});

test('同一个空列表，总量 0 与总量 10 给出不同判定（判据是总量）', () => {
  const emptyList = { items: [] };
  assert.equal(classify({ ...emptyList, totalAll: 0 }).reason, 'no_data');
  assert.equal(classify({ ...emptyList, totalAll: 10, hasFilter: true }).reason, 'filtered');
});

test('总量字段兼容 total 别名与 listLength/count 计数', () => {
  assert.equal(classify({ total: 0, count: 0 }).reason, 'no_data');
  assert.equal(classify({ total: 7, listLength: 0, hasFilter: true }).reason, 'filtered');
  assert.equal(totalCount({ totalAll: '3' }), 3);
  assert.equal(totalCount({ totalAll: -2 }), 0);
  assert.equal(isListEmpty({ rows: [] }), true);
  assert.equal(isListEmpty({ rows: [1] }), false);
  assert.equal(hasActiveFilter({ filters: ['status'] }), true);
});

test('总量为零即使带筛选也是真空：主动作是创建而不是清除', () => {
  const s = classify({ hasFilter: true, totalAll: 0, items: [] });
  assert.equal(s.reason, 'no_data');
  assert.equal(s.action.kind, 'create');
  assert.notEqual(s.action.kind, 'clear');
  assert.equal(canClear({ hasFilter: true, totalAll: 0 }), false);
});

test('加载出错优先级最高，压过筛选与删除上下文', () => {
  const s = classify({ error: new Error('network'), hasFilter: true, totalAll: 0, lastAction: 'delete-last' });
  assert.equal(s.reason, 'error');
  assert.equal(s.action.kind, 'retry');
  assert.equal(s.action.text, '重试');
});

test('当前列表有数据时判定 not_empty，空状态不该渲染', () => {
  const s = classify({ totalAll: 5, items: [{ id: 1 }] });
  assert.equal(s.reason, 'not_empty');
  assert.equal(s.listEmpty, false);
  assert.equal(s.action.kind, 'none');
});

// ===== 第四类：删掉最后一条，靠操作上下文识别「全部处理完」 =====
test('删掉最后一条后：提示已经全部处理完，主动作是完成而非创建', () => {
  const ctx = { totalAll: 0, items: [], lastAction: 'delete-last' };
  assert.equal(isDeleteLastContext(ctx), true);
  const s = classify(ctx);
  assert.equal(s.reason, EMPTY_REASONS.ALL_DONE);
  assert.equal(s.title, '已经全部处理完了');
  assert.equal(s.action.kind, 'done');
  assert.equal(s.action.text, '完成');
  assert.notEqual(s.action.kind, 'create');
  assert.equal(s.secondaryAction.kind, 'create');
  assert.equal(s.secondaryAction.text, '新建一条');
});

test('同一个空列表没有删除上下文时是真空引导创建，上下文改变含义', () => {
  const snapshot = { totalAll: 0, items: [] };
  assert.equal(classify(snapshot).reason, 'no_data');
  assert.equal(classify({ ...snapshot, lastAction: 'delete-last' }).reason, 'all_done');
});

test('删除最后一条的多种上下文字段写法都能识别', () => {
  assert.equal(decideReason({ afterAction: 'delete-last', items: [] }), 'all_done');
  assert.equal(decideReason({ operation: 'delete_last', items: [] }), 'all_done');
  assert.equal(decideReason({ deletedLast: true, items: [] }), 'all_done');
  assert.equal(decideReason({ lastAction: 'delete', wasLast: true, items: [] }), 'all_done');
  assert.equal(decideReason({ lastAction: 'delete', items: [] }), 'no_data');
});

test('删除上下文但列表还有数据时不是收尾空态', () => {
  assert.equal(decideReason({ lastAction: 'delete-last', items: [1, 2] }), 'not_empty');
});

// ===== 文案拆分规则与表完整性 =====
test('空状态类型超过三类就拆文案（当前 5 个可渲染类型）', () => {
  assert.equal(shouldSplitCopy(5), true);
  assert.equal(shouldSplitCopy(4), true);
  assert.equal(shouldSplitCopy(3), false);
  assert.equal(shouldSplitCopy(2), false);
});

test('文案表每个可渲染原因都有完整文案和合法主动作', () => {
  const result = validateCopyTable();
  assert.deepEqual(result.problems, []);
  assert.equal(result.ok, true);
  for (const [reason, copy] of Object.entries(EMPTY_COPY)) {
    if (reason === 'not_empty') continue;
    assert.ok(copy.title && copy.description && copy.ctaText, `${reason} 文案不完整`);
    assert.ok(EMPTY_ACTIONS.includes(copy.action), `${reason} 动作非法`);
    assert.equal(fits(copy.ctaText, { width: 120, perChar: 14 }).ok, true, `${reason} 按钮文案过长`);
  }
});

test('五类原因的引导动作与反馈结论一一对应', () => {
  const cases = [
    [{ error: true }, 'error', 'retry'],
    [{ lastAction: 'delete-last', items: [] }, 'all_done', 'done'],
    [{ hasFilter: true, totalAll: 9, items: [] }, 'filtered', 'clear'],
    [{ firstVisit: true, totalAll: 0 }, 'first', 'create'],
    [{ totalAll: 0 }, 'no_data', 'create'],
  ];
  for (const [ctx, reason, actKind] of cases) {
    const s = classify(ctx);
    assert.equal(s.reason, reason, `原因不符: ${JSON.stringify(ctx)}`);
    assert.equal(s.action.kind, actKind, `动作不符: ${reason}`);
  }
});

test('反例：筛选空态的任何主路径都不会引导去创建', () => {
  const s = classify({ hasFilter: true, totalAll: 10, items: [] });
  assert.notEqual(s.action.kind, 'create');
  assert.ok(!/去创建|创建第/.test(s.title + s.description + s.action.text));
});

// ===== 确定性：同一份数据重放两次给同样的判定 =====
const replayFixtures = [
  { error: true },
  { hasFilter: true, totalAll: 10, items: [] },
  { hasFilter: true, totalAll: 0 },
  { firstVisit: true, totalAll: 0 },
  { totalAll: 0, items: [] },
  { totalAll: 3, items: [] },
  { lastAction: 'delete-last', totalAll: 0, items: [] },
  { totalAll: 2, items: [{ id: 1 }] },
  { deletedLast: true },
];

test('同一快照 classify 两次结果深相等', () => {
  for (const ctx of replayFixtures) {
    assert.deepEqual(classify(ctx), classify(ctx));
  }
});

test('replayReasons / replayClassify 重放两次完全一致', () => {
  const first = replayReasons(replayFixtures);
  const second = replayReasons(replayFixtures);
  assert.deepEqual(first, second);
  assert.deepEqual(first, [
    'error', 'filtered', 'no_data', 'first', 'no_data',
    'filtered', 'all_done', 'not_empty', 'all_done',
  ]);
  assert.deepEqual(replayClassify(replayFixtures), replayClassify(replayFixtures));
});

test('总量在 ±20% 扰动下分类结论不变（判据误差不超过两成）', () => {
  for (const scale of [0.8, 1, 1.2]) {
    const total = Math.round(10 * scale); // 8 / 10 / 12，始终为正
    assert.equal(decideReason({ hasFilter: true, totalAll: total, items: [] }), 'filtered');
  }
  assert.equal(decideReason({ totalAll: 0 }), 'no_data'); // 零乘任何系数还是零
});

// ===== 埋点：单独打点，带「空的原因」和「用户接下来的动作」两个维度 =====
test('曝光事件载荷固定为 event + reason + suggestedAction', () => {
  const view = classify({ hasFilter: true, totalAll: 10, items: [] });
  assert.deepEqual(buildEmptyViewEvent(view), {
    event: EMPTY_TRACK_EVENT.VIEW,
    reason: 'filtered',
    suggestedAction: 'clear',
  });
  assert.equal(buildEmptyViewEvent({ totalAll: 0 }).reason, 'no_data');
});

test('动作事件载荷固定为 event + reason + action 两个维度', () => {
  assert.deepEqual(buildEmptyActionEvent('all_done', 'done'), {
    event: EMPTY_TRACK_EVENT.ACTION,
    reason: 'all_done',
    action: 'done',
  });
});

test('事件载荷是纯数据，重放两次深相等且不含时间戳字段', () => {
  const p1 = buildEmptyViewEvent({ lastAction: 'delete-last', items: [] });
  const p2 = buildEmptyViewEvent({ lastAction: 'delete-last', items: [] });
  assert.deepEqual(p1, p2);
  assert.ok(!('ts' in p1) && !('time' in p1) && !('timestamp' in p1));
});

test('tracker 收集事件并把载荷送给 emit，click 取主/次按钮动作', () => {
  const sent = [];
  const tracker = createEmptyTracker((e) => sent.push(e));
  const filtered = tracker.view({ hasFilter: true, totalAll: 4, items: [] });
  assert.equal(filtered.event, 'empty_state_view');
  tracker.act('filtered', 'clear');
  const doneState = classify({ lastAction: 'delete-last', items: [] });
  tracker.click(doneState); // 主按钮 done
  tracker.click(doneState, doneState.secondaryAction.kind); // 次级 create
  assert.equal(tracker.events.length, 4);
  assert.equal(sent.length, 4);
  assert.deepEqual(tracker.events.map((e) => [e.event, e.reason, e.action ?? e.suggestedAction]), [
    ['empty_state_view', 'filtered', 'clear'],
    ['empty_state_action', 'filtered', 'clear'],
    ['empty_state_action', 'all_done', 'done'],
    ['empty_state_action', 'all_done', 'create'],
  ]);
});

test('emit 抛错不影响事件留存与返回', () => {
  const tracker = createEmptyTracker(() => { throw new Error('上报挂了'); });
  const payload = tracker.view({ totalAll: 0 });
  assert.equal(payload.reason, 'no_data');
  assert.equal(tracker.events.length, 1);
});

test('churnByReason 按原因算转化率与流失率并按流失降序', () => {
  const events = [
    { event: 'empty_state_view', reason: 'error' },
    { event: 'empty_state_action', reason: 'error', action: 'retry' },
    { event: 'empty_state_view', reason: 'error' },
    { event: 'empty_state_view', reason: 'filtered' },
    { event: 'empty_state_action', reason: 'filtered', action: 'clear' },
    { event: 'empty_state_view', reason: 'no_data' },
  ];
  const rows = churnByReason(events);
  const by = Object.fromEntries(rows.map((r) => [r.reason, r]));
  assert.equal(by.error.views, 2);
  assert.equal(by.error.actions, 1);
  assert.equal(by.error.churnRate, 0.5);
  assert.equal(by.filtered.churnRate, 0);
  assert.equal(by.no_data.churnRate, 1);
  assert.deepEqual(rows.map((r) => r.reason), ['no_data', 'error', 'filtered']);
  assert.deepEqual(guidancePriority(events, { threshold: 0.5 }).map((r) => r.reason), ['no_data', 'error']);
  assert.deepEqual(guidancePriority(events, { threshold: 0.6 }).map((r) => r.reason), ['no_data']);
});

test('埋点两个维度覆盖全部五类原因（维度枚举闭环）', () => {
  const tracker = createEmptyTracker();
  for (const ctx of [
    { error: true },
    { lastAction: 'delete-last', items: [] },
    { hasFilter: true, totalAll: 3, items: [] },
    { firstVisit: true, totalAll: 0 },
    { totalAll: 0 },
  ]) {
    const s = tracker.view(ctx);
    tracker.click(classify(ctx));
    assert.ok(typeof s.reason === 'string');
    assert.ok(EMPTY_ACTIONS.includes(s.suggestedAction) || s.suggestedAction === 'none');
  }
  const reasons = new Set(tracker.events.filter((e) => e.event === 'empty_state_view').map((e) => e.reason));
  assert.equal(reasons.size, 5);
});

// ===== 呈现选型：轻量文案+按钮 vs 重量插图+步骤，按成本与转化两项排序 =====
test('两种呈现都显式给出开发成本与转化率', () => {
  assert.equal(PRESENTATION_OPTIONS.length, 2);
  for (const o of PRESENTATION_OPTIONS) {
    assert.ok(o.devCost > 0 && o.conversion > 0 && o.conversion <= 1);
  }
});

test('按归一化加权排序，规划估值下 compact 得分第一', () => {
  const ranked = rankPresentations();
  assert.equal(ranked[0].id, 'compact');
  assert.ok(ranked[0].score > ranked[1].score);
  assert.ok(ranked[0].costScore === 1); // 成本最低，成本分归一为 1
  assert.ok(Math.abs(ranked[1].conversionScore - 0.66 / 0.66) < 1e-9);
});

test('权重 ±20% 扰动下最优呈现不变（三个结论误差不超过两成）', () => {
  const winner = rankPresentations()[0].id;
  for (const w of [0.4, 0.5, 0.6]) {
    const top = rankPresentations(PRESENTATION_OPTIONS, { conversionWeight: w, costWeight: 1 - w })[0].id;
    assert.equal(top, winner);
  }
  assert.deepEqual(robustPresentationWinner(), { winner: 'compact', stable: true, band: 0.2 });
  assert.equal(chooseEmptyPresentation().selected, 'compact');
  assert.equal(chooseEmptyPresentation().stable, true);
});

test('选型函数是数据驱动的：高转化的重量方案在数字变化后可以反超', () => {
  const options = [
    { id: 'compact', devCost: 1, conversion: 0.3 },
    { id: 'guided', devCost: 2, conversion: 0.9 },
  ];
  assert.equal(rankPresentations(options)[0].id, 'guided');
  assert.equal(robustPresentationWinner(options, { band: 0.2 }).winner, 'guided');
});

