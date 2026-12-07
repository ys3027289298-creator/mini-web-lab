
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  layout, groups, render, next,
  GAP, MORE_WIDTH, MIN_TOUCH_WIDTH, DEFAULT_BREAKPOINT,
  estimateLabelWidth, resolveWidth, widestLanguageWidth, budgetWidth,
  totalWidth, fittingCount,
  createUsageStats, usageCount, importanceRanking,
  groupOrderOf, menuGroups, buildMenu,
  minimumUsableWidth, computeBreakpoint, resolveMode,
  focusMenuEntry, focusTrigger, createMenuController, moveMenuFocus,
} from '../src/toolbar.mjs';

const items = Array.from({ length: 6 }, (_, i) => ({ id: i }));
test('空间够时全部可见', () => {
  assert.equal(layout(items, 1000).needMore, false);
});
test('空间不够时折叠', () => {
  assert.equal(layout(items, 300).needMore, true);
});
test('折叠后溢出项不为空', () => {
  assert.ok(layout(items, 300).overflow.length > 0);
});
test('可见加溢出等于总数', () => {
  const r = layout(items, 300);
  assert.equal(r.visible.length + r.overflow.length, items.length);
});
test('按组切分', () => {
  const r = groups([{ id: 1, group: 'a' }, { id: 2, group: 'a' }, { id: 3, group: 'b' }]);
  assert.equal(r.length, 2);
});
test('同组归到一起', () => {
  const r = groups([{ id: 1, group: 'a' }, { id: 2, group: 'a' }]);
  assert.equal(r[0].items.length, 2);
});
test('禁用项标记禁用', () => {
  assert.equal(render([{ disabled: true }])[0].disabled, true);
});
test('禁用项不参与 Tab', () => {
  assert.equal(render([{ disabled: true }])[0].tabIndex, -1);
});
test('方向键跳到下一项', () => {
  assert.equal(next([{ id: 0 }, { id: 1 }], 0, 1), 1);
});
test('跳过禁用项', () => {
  assert.equal(next([{ id: 0 }, { id: 1, disabled: true }, { id: 2 }], 0, 1), 2);
});
test('全禁用返回负一', () => {
  assert.equal(next([{ disabled: true }], 0, 1), -1);
});

// ===== 宽度：按实测值累加，累计宽度加间距不超过可用宽度 =====

test('totalWidth 是累计宽度加间距', () => {
  assert.equal(totalWidth([{ width: 100 }, { width: 100 }, { width: 100 }], { gap: 8 }), 316); // 300 + 2 个按钮间距
  assert.equal(
    totalWidth([{ width: 100 }, { width: 100 }], { gap: 8, withMore: true, moreWidth: 60 }),
    276, // 200 + 按钮间距 8 + 更多按钮前间距 8 + 更多宽度 60
  );
});

test('fittingCount 严格按式子给出最大前缀数量', () => {
  const seq = [{ width: 100 }, { width: 100 }, { width: 100 }];
  assert.equal(fittingCount(seq, 208, { gap: 8 }), 2);
  assert.equal(fittingCount(seq, 207, { gap: 8 }), 1);
  assert.equal(fittingCount(seq, 276, { gap: 8, reserveWidth: 68 }), 2);
  assert.equal(fittingCount(seq, 275, { gap: 8, reserveWidth: 68 }), 1);
});

test('写死的 80 估值会把宽文字按钮算多：实测式子只放得下 1 个', () => {
  const wideText = [{ id: 'a', width: 120 }, { id: 'b', width: 120 }, { id: 'c', width: 120 }];
  const fixedEstimate = Math.floor((300 - MORE_WIDTH) / 80);
  assert.equal(fixedEstimate, 3);
  assert.equal(fittingCount(wideText, 300, { gap: GAP, reserveWidth: MORE_WIDTH + GAP }), 1);
});

test('纯图标按钮比 80 估值窄：实测能放下 4 个而不是 3 个', () => {
  const icons = Array.from({ length: 5 }, (_, i) => ({ id: `i${i}`, width: 44 }));
  const fixedEstimate = Math.floor((300 - MORE_WIDTH) / 80);
  assert.equal(fixedEstimate, 3);
  assert.equal(fittingCount(icons, 300, { gap: GAP, reserveWidth: MORE_WIDTH + GAP }), 4);
});

test('resolveWidth 优先使用各种实测宽度字段', () => {
  assert.equal(resolveWidth({ id: 'save', width: 104, label: '保存' }), 104);
  assert.equal(resolveWidth({ measuredWidth: 90 }), 90);
  assert.equal(resolveWidth({ outerWidth: 77 }), 77);
  assert.equal(resolveWidth({ widths: { en: 88 }, lang: undefined }, { lang: 'en' }), 88);
});

test('没有实测宽度时：文字按文案估算，纯图标按图标宽度兜底，裸按钮用 80', () => {
  assert.equal(resolveWidth({ label: '保存' }), 52);
  assert.equal(resolveWidth({ label: 'Save' }), 55);
  assert.equal(resolveWidth({ icon: true }), 44);
  assert.equal(resolveWidth({ id: 'x' }), 80);
  assert.equal(resolveWidth({ id: 'x' }, { itemWidth: 120 }), 120);
});

// ===== 国际化：余量由最长语言定出 =====

test('多语言宽度取最长语言（德文最宽）', () => {
  const save = { id: 'save', labels: { zh: '保存', en: 'Save', de: 'Speichern' } };
  const longest = widestLanguageWidth(save);
  assert.equal(longest.lang, 'de');
  assert.equal(longest.width, estimateLabelWidth('Speichern'));
  assert.ok(estimateLabelWidth('Speichern') > estimateLabelWidth('Save'));
  assert.ok(estimateLabelWidth('Save') > estimateLabelWidth('保存'));
  assert.equal(
    budgetWidth(save, { reserveLongest: false, lang: 'zh' }),
    estimateLabelWidth('保存'),
  );
});

test('默认按最长语言预算会收敛容量，关掉余量按当前语言计算', () => {
  const multilingual = [
    { id: 'save', labels: { zh: '保存', en: 'Save', de: 'Speichern' }, widths: { zh: 64, en: 88, de: 112 } },
    { id: 'print', labels: { zh: '打印', en: 'Print', de: 'Drucken' }, widths: { zh: 64, en: 76, de: 96 } },
  ];
  assert.equal(fittingCount(multilingual, 230, { gap: 8, reserveWidth: 68 }), 1);
  assert.equal(
    fittingCount(multilingual, 230, { gap: 8, reserveWidth: 68, reserveLongest: false, lang: 'zh' }),
    2,
  );
});

// ===== 频次统计与重要性 =====

test('频次统计器记录、批量写入与读取', () => {
  const stats = createUsageStats();
  stats.record('save', 5000);
  stats.record('save');
  stats.recordBatch([['undo', 300], { id: 'copy', count: 200 }]);
  assert.equal(stats.count('save'), 5001);
  assert.equal(stats.count('undo'), 300);
  assert.equal(stats.count('copy'), 200);
  assert.equal(stats.count('missing'), 0);
  assert.deepEqual(stats.counts(), { save: 5001, undo: 300, copy: 200 });
});

test('频次来源兼容统计器、Map、普通对象，按钮自带字段优先', () => {
  assert.equal(usageCount({ id: 'save' }, createUsageStats({ save: 9 })), 9);
  assert.equal(usageCount({ id: 'save' }, new Map([['save', 7]])), 7);
  assert.equal(usageCount({ id: 'save' }, { save: 5 }), 5);
  assert.equal(usageCount({ id: 'save', frequency: 100 }, { save: 1 }), 100);
  assert.equal(usageCount({ id: 'none' }, null), 0);
});

test('非法频次增量就地抛错', () => {
  const stats = createUsageStats();
  assert.throws(() => stats.record('x', -1), RangeError);
  assert.throws(() => stats.record(null, 1), TypeError);
});

// 运营后台配置：注册顺序与重要性无关，保存排在最后但使用频次最高。
const storyItems = [
  { id: 'new', group: 'file', width: 96, frequency: 100 },
  { id: 'open', group: 'file', width: 96, frequency: 50 },
  { id: 'export', group: 'file', width: 112, frequency: 30 },
  { id: 'copy', group: 'edit', width: 72, frequency: 200 },
  { id: 'undo', group: 'edit', width: 72, frequency: 300 },
  { id: 'save', group: 'file', width: 104, frequency: 5000 },
];
const storyFrequencies = { new: 100, open: 50, export: 30, copy: 200, undo: 300, save: 5000 };

test('保存排在注册末尾且频次最高：工具栏模式下按重要性收起，它留在外面', () => {
  const stats = createUsageStats(storyFrequencies);
  const r = layout(storyItems, 360, { usage: stats, breakpoint: 300 });
  assert.equal(r.mode, 'toolbar');
  assert.deepEqual(r.visible.map((x) => x.id), ['copy', 'undo', 'save']);
  assert.deepEqual(r.overflow.map((x) => x.id), ['new', 'open', 'export']);
  assert.deepEqual(r.collapsed.map((x) => x.id), ['export', 'open', 'new']);
  assert.equal(r.usedWidth, 332);
  assert.ok(r.withinBudget);
  assert.ok(r.visible.some((x) => x.id === 'save'));
});

test('频次通过外部统计表传入时与按钮自带频次得到同一结果', () => {
  const viaStats = layout(storyItems.map(({ frequency, ...rest }) => rest), 360, {
    usage: createUsageStats(storyFrequencies),
    breakpoint: 300,
  });
  const viaObject = layout(storyItems.map(({ frequency, ...rest }) => rest), 360, {
    frequencies: storyFrequencies,
    breakpoint: 300,
  });
  const direct = layout(storyItems, 360, { breakpoint: 300 });
  for (const r of [viaStats, viaObject, direct]) {
    assert.deepEqual(r.visible.map((x) => x.id), ['copy', 'undo', 'save']);
  }
});

test('没有频次数据时全部同权，收起方向退回注册尾部优先', () => {
  const uniform = Array.from({ length: 6 }, (_, i) => ({ id: i, width: 80 }));
  const r = layout(uniform, 300);
  assert.deepEqual(r.visible.map((x) => x.id), [0, 1]);
  assert.deepEqual(r.overflow.map((x) => x.id), [2, 3, 4, 5]);
  assert.deepEqual(r.collapsed.map((c) => c.id), [5, 4, 3, 2]);
});

test('展示顺序始终是注册顺序，不按频次动态重排，位置不会跳', () => {
  const r = layout(storyItems, 375);
  assert.equal(r.mode, 'bottom-bar');
  assert.deepEqual(r.visible.map((x) => x.id), ['copy', 'undo', 'save']);
  const ranking = importanceRanking(storyItems).map((x) => x.id);
  assert.deepEqual(ranking.slice(0, 3), ['save', 'undo', 'copy']);
});

// ===== 更多菜单分组 =====

test('layout 产出的菜单按分组聚合，组顺序与完整配置的组序一致', () => {
  const r = layout(storyItems, 320);
  assert.deepEqual(r.menu.groupOrder, ['file', 'edit']);
  assert.equal(r.menu.sections[0].id, 'file');
  assert.deepEqual(r.menu.sections[0].items.map((i) => i.id), ['new', 'open', 'export']);
  assert.equal(r.menu.sections[0].dividerBefore, false);
  assert.equal(r.menu.sections[1].id, 'edit');
  assert.deepEqual(r.menu.sections[1].items.map((i) => i.id), ['copy']);
  assert.equal(r.menu.sections[1].dividerBefore, true);
});

test('menuGroups 合并同组、组内保持注册顺序，并支持显式组序与标题', () => {
  const overflow = [
    { id: 'a2', group: 'a' },
    { id: 'b1', group: 'b' },
    { id: 'a1', group: 'a' },
  ];
  const sections = menuGroups(overflow, {
    groupOrder: ['a', 'b'],
    groupLabels: { a: '文件', b: '编辑' },
  });
  assert.deepEqual(sections.map((s) => s.id), ['a', 'b']);
  assert.deepEqual(sections[0].items.map((i) => i.id), ['a2', 'a1']);
  assert.equal(sections[0].label, '文件');
});

test('buildMenu 的分隔线只落在组之间，第一项前面没有分隔', () => {
  const menu = buildMenu([{ id: 1, group: 'a' }, { id: 2, group: 'b' }, { id: 3, group: 'c' }]);
  assert.deepEqual(menu.sections.map((s) => s.dividerBefore), [false, true, true]);
  assert.deepEqual(menu.items.map((i) => i.id), [1, 2, 3]);
});

test('某组的首个按钮留在工具栏时，菜单组序仍按完整配置对齐', () => {
  const all = [
    { id: 'a-keep', group: 'a', width: 80 },
    { id: 'b-go', group: 'b', width: 80 },
    { id: 'a-go', group: 'a', width: 80 },
  ];
  const menu = buildMenu([all[1], all[2]], all);
  assert.deepEqual(groupOrderOf(all), ['a', 'b']);
  assert.deepEqual(menu.groupOrder, ['a', 'b']);
  assert.deepEqual(menu.sections.map((s) => s.id), ['a', 'b']);
});

// ===== 窄屏兜底与断点 =====

test('断点由最小可用宽度几何算出，默认 476，贴近 480 设计基准', () => {
  assert.equal(minimumUsableWidth(), 4 * 96 + 4 * 8 + 60);
  assert.equal(DEFAULT_BREAKPOINT, 476);
  assert.equal(computeBreakpoint(), 476);
  assert.equal(minimumUsableWidth({ essentialCount: 3, minActionWidth: 48, gap: 8, moreWidth: 56 }), 224);
});

test('显式 breakpoint 或 minUsableWidth 优先于推导值', () => {
  assert.equal(computeBreakpoint({ minUsableWidth: 400 }), 400);
  assert.equal(computeBreakpoint({ breakpoint: 640 }), 640);
});

test('低于断点切换底部操作条，达到断点使用顶部工具栏', () => {
  assert.equal(resolveMode(320).mode, 'bottom-bar');
  assert.equal(resolveMode(375).mode, 'bottom-bar');
  assert.equal(resolveMode(475).mode, 'bottom-bar');
  assert.equal(resolveMode(476).mode, 'toolbar');
  assert.equal(resolveMode(768).mode, 'toolbar');
  const phone = layout(storyItems, 375);
  assert.equal(phone.mode, 'bottom-bar');
  assert.equal(phone.breakpoint, 476);
  assert.deepEqual(phone.visible.map((x) => x.id), ['copy', 'undo', 'save']);
  const desktop = layout(storyItems, 1024);
  assert.equal(desktop.mode, 'toolbar');
  assert.equal(desktop.needMore, false);
});

test('底部操作条对纯图标按钮施加最小可点槽位宽度', () => {
  const oneIcon = layout([{ id: 'only', icon: true }], 360);
  assert.equal(oneIcon.mode, 'bottom-bar');
  assert.equal(oneIcon.usedWidth, MIN_TOUCH_WIDTH);
  const icons = Array.from({ length: 6 }, (_, i) => ({ id: `i${i}`, icon: true }));
  const narrow = layout(icons, 200);
  assert.deepEqual(narrow.visible.map((x) => x.id), ['i0', 'i1']);
  assert.equal(narrow.usedWidth, 168);
  assert.ok(narrow.needMore);
});

// ===== 键盘可达性：打开进菜单，关闭回触发按钮 =====

const keyboardMenu = [
  { id: 'save', label: '保存' },
  { id: 'export', label: '导出', disabled: true },
  { id: 'print', label: '打印' },
];

test('打开菜单时焦点移进第一个可用项', () => {
  const entry = focusMenuEntry(keyboardMenu);
  assert.equal(entry.moved, true);
  assert.equal(entry.focusIndex, 0);
  assert.equal(entry.focusId, 'save');
});

test('打开时优先落到指定项，禁用项不会成为焦点', () => {
  assert.equal(focusMenuEntry(keyboardMenu, { preferredId: 'print' }).focusIndex, 2);
  assert.equal(focusMenuEntry(keyboardMenu, { currentIndex: 2 }).focusId, 'print');
  const allDisabled = focusMenuEntry([{ id: 'x', disabled: true }]);
  assert.equal(allDisabled.focusIndex, -1);
  assert.equal(allDisabled.moved, false);
});

test('关闭菜单的焦点计划是回到触发按钮', () => {
  assert.deepEqual(focusTrigger('more-btn'), { focusId: 'more-btn', restore: true });
  assert.deepEqual(focusTrigger({ id: 'more-btn' }), { focusId: 'more-btn', restore: true });
  assert.deepEqual(focusTrigger(null), { focusId: null, restore: false });
});

test('菜单控制器：打开聚焦内部、Tab 循环跳过禁用项、关闭恢复触发按钮', () => {
  const plans = [];
  const controller = createMenuController({
    items: keyboardMenu,
    trigger: { id: 'more-btn' },
    onFocus: (plan) => plans.push(plan),
  });
  assert.equal(controller.isOpen, false);
  const opened = controller.open();
  assert.equal(controller.isOpen, true);
  assert.equal(opened.focusId, 'save');
  assert.equal(controller.focusId, 'save');

  const down = controller.move(1);
  assert.equal(down.focusIndex, 2);
  assert.equal(controller.focusId, 'print');

  const tabWrap = controller.tab(true);
  assert.equal(tabWrap.focusIndex, 0);

  const tabForward = controller.tab(false);
  assert.equal(tabForward.focusIndex, 2);

  const escaped = controller.handleKey('Escape');
  assert.equal(escaped.action, 'close');
  assert.equal(escaped.focusId, 'more-btn');
  assert.equal(controller.isOpen, false);
  assert.equal(controller.focusIndex, -1);
  assert.ok(plans.some((p) => p.type === 'open' && p.focusId === 'save'));
  assert.ok(plans.some((p) => p.type === 'close' && p.restore === true));
});

test('菜单打开时 Tab 被接管且在菜单内循环，不会跑到页面别处', () => {
  const controller = createMenuController({ items: keyboardMenu, trigger: 'more' });
  controller.open();
  const tab = controller.handleKey('Tab', { shiftKey: false });
  assert.equal(tab.action, 'tab');
  assert.equal(tab.preventDefault, true);
  assert.equal(tab.focusIndex, 2);
  const shiftTab = controller.handleKey('Tab', { shiftKey: true });
  assert.equal(shiftTab.focusIndex, 0);
  assert.equal(controller.handleKey('Enter'), null);
  controller.close();
  assert.equal(controller.handleKey('Tab'), null);
});

test('Home/End 跳到菜单首尾可用项', () => {
  const controller = createMenuController({ items: keyboardMenu, trigger: 'more' });
  controller.open();
  assert.equal(controller.handleKey('Home').focusId, 'save');
  assert.equal(controller.handleKey('End').focusId, 'print');
});

test('moveMenuFocus 与方向键导航同语义：循环并跳过禁用项', () => {
  assert.equal(moveMenuFocus(keyboardMenu, 0, 1), 2);
  assert.equal(moveMenuFocus(keyboardMenu, 2, 1), 0);
  assert.equal(moveMenuFocus([{ disabled: true }], 0, 1), -1);
});

// ===== 验收口径：确定性重放与三项关注指标 =====

test('同一屏宽重放两次，可见集合、溢出集合与收起序列完全一致', () => {
  const widths = [0, 100, 200, 280, 320, 360, 375, 414, 475, 476, 480, 600, 768, 1024, 1440];
  const signature = (w) => {
    const stats = createUsageStats(storyFrequencies);
    const r = layout(storyItems, w, { usage: stats });
    return JSON.stringify({
      mode: r.mode,
      visible: r.visible.map((x) => x.id),
      overflow: r.overflow.map((x) => x.id),
      collapsed: r.collapsed.map((x) => x.id),
      menu: r.menu.sections.map((s) => [s.id, s.items.map((i) => i.id)]),
    });
  };
  for (const w of widths) {
    assert.equal(signature(w), signature(w), `屏宽 ${w} 两次重放结果不一致`);
  }
});

test('宽度计算、收起顺序、断点位置三项指标都有可核对的确定值', () => {
  // 宽度：与测试内独立书写的累加参考式逐档一致（精确相等，比两成误差更严）。
  const referenceFit = (seq, w, gap, reserve) => {
    let used = 0;
    let n = 0;
    for (const it of seq) {
      const step = it.width + (n > 0 ? gap : 0);
      if (used + step > w - reserve) break;
      used += step;
      n += 1;
    }
    return n;
  };
  const seq = [{ width: 120 }, { width: 44 }, { width: 96 }, { width: 72 }, { width: 104 }];
  for (const w of [240, 300, 360, 480, 720]) {
    assert.equal(fittingCount(seq, w, { gap: 8, reserveWidth: 68 }), referenceFit(seq, w, 8, 68));
  }
  // 收起顺序：扫过全部典型屏宽，频次最高的保存始终留在可见集合。
  for (const w of [280, 320, 360, 375, 414, 480, 768]) {
    const r = layout(storyItems, w);
    assert.ok(r.visible.some((x) => x.id === 'save'), `屏宽 ${w} 下保存被收走`);
  }
  // 断点：推导值 476 与设计基准 480 的偏差在两成以内。
  assert.ok(Math.abs(DEFAULT_BREAKPOINT - 480) / 480 <= 0.2);
  assert.equal(resolveMode(375).mode, 'bottom-bar');
  assert.equal(resolveMode(768).mode, 'toolbar');
});

test('非法输入快速失败而不是给出静默的错误布局', () => {
  assert.throws(() => layout(null, 300), TypeError);
  assert.throws(() => layout(storyItems, -1), RangeError);
  assert.throws(() => layout(storyItems, 'wide'), RangeError);
});
