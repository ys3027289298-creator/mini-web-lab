
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  firstFocusable,
  createFocusManager,
  mergeDescribedBy,
  fieldError,
  errorCoverage,
  createCombobox,
  widgetKeyboardAttrs,
  isInteractiveElement,
  auditPage,
  meetsThreshold,
  failingMetrics,
  repairPriority,
  rankRepairs,
  compareRemediations,
} from '../src/a11y.mjs';

// —— 焦点管理 ——
function harness(nodes) {
  const focus = [];
  return {
    focus,
    setFocus: (el) => { focus.push(el?.id); },
    getActive: () => ({ id: 'trigger' }),
    focusables: () => nodes,
    dialog: { id: 'dialog-root' },
    isUsable: (el) => !el.removed,
  };
}

test('打开时焦点移到弹窗内第一个可聚焦元素', () => {
  const h = harness([
    { id: 'skip', tabIndex: 0, visible: false },
    { id: 'first', tabIndex: 0, order: 1 },
    { id: 'second', tabIndex: 0, order: 2 },
  ]);
  const fm = createFocusManager(h);
  fm.open();
  assert.deepEqual(h.focus, ['first']);
  assert.equal(fm.saved.id, 'trigger');
});
test('关闭时焦点还回原处，而不是页面顶部', () => {
  const h = harness([{ id: 'first', tabIndex: 0, order: 1 }]);
  const fm = createFocusManager(h);
  fm.open();
  fm.close();
  assert.deepEqual(h.focus, ['first', 'trigger']);
});
test('原焦点已不在 DOM 时走回退，不丢到页面顶部', () => {
  const h = harness([{ id: 'first', tabIndex: 0, order: 1 }]);
  const fm = createFocusManager({ ...h, getActive: () => ({ id: 'removed-trigger', removed: true }), fallback: { id: 'fallback' } });
  fm.open();
  assert.equal(fm.saved, null);
  fm.close();
  assert.deepEqual(h.focus, ['first', 'fallback']);
});
test('没有可聚焦元素时聚焦弹窗容器', () => {
  const h = harness([]);
  const fm = createFocusManager(h);
  assert.equal(fm.open().id, 'dialog-root');
});
test('重复打开不覆盖保存的原焦点', () => {
  const h = harness([{ id: 'first', tabIndex: 0, order: 1 }]);
  const fm = createFocusManager(h);
  fm.open();
  fm.open();
  fm.close();
  assert.deepEqual(h.focus, ['first', 'trigger']);
});
test('未打开就关闭什么都不做', () => {
  const h = harness([{ id: 'first', tabIndex: 0, order: 1 }]);
  createFocusManager(h).close();
  assert.deepEqual(h.focus, []);
});

// —— 错误提示 ——
test('有错时同时给文字和 aria-describedby', () => {
  const r = fieldError({ id: 'email', error: '请输入邮箱', describedBy: 'hint' });
  assert.equal(r.attrs['aria-invalid'], 'true');
  assert.equal(r.attrs['aria-describedby'], 'hint email-error');
  assert.equal(r.message.text, '请输入邮箱');
  assert.equal(r.message.id, 'email-error');
});
test('无错时撤掉错误描述但保留原有 hint', () => {
  const r = fieldError({ id: 'email', error: null, describedBy: 'hint email-error' });
  assert.equal(r.attrs['aria-describedby'], 'hint');
  assert.equal(r.attrs['aria-invalid'], undefined);
  assert.equal(r.message, null);
});
test('描述 id 去重且保持顺序', () => {
  assert.equal(mergeDescribedBy('a b', ['b', 'c'], ' a '), 'a b c');
});
test('覆盖率按关联数算', () => {
  assert.equal(errorCoverage([
    { describedBy: 'a err', errorId: 'err' },
    { describedBy: '', errorId: 'err' },
  ]), 0.5);
  assert.equal(errorCoverage([]), 1);
});

// —— 自定义下拉键盘映射 ——
test('初始 aria-expanded 为 false', () => {
  const c = createCombobox({ options: ['甲', '乙', '丙'] });
  assert.equal(c.attrs()['aria-expanded'], 'false');
  assert.equal(c.attrs().role, 'combobox');
  assert.equal(c.attrs()['aria-controls'], c.listboxId);
});
test('下键打开并落到首项', () => {
  const c = createCombobox({ options: ['甲', '乙'] });
  const r = c.keydown('ArrowDown');
  assert.equal(c.isOpen, true);
  assert.equal(c.activeIndex, 0);
  assert.equal(c.attrs()['aria-expanded'], 'true');
  assert.equal(c.attrs()['aria-activedescendant'], c.optionId(0));
  assert.equal(r.preventDefault, true);
});
test('上键在未展开时打开并落到末项', () => {
  const c = createCombobox({ options: ['甲', '乙', '丙'] });
  c.keydown('ArrowUp');
  assert.equal(c.activeIndex, 2);
});
test('上下键在项间移动且回绕', () => {
  const c = createCombobox({ options: ['甲', '乙', '丙'] });
  c.open();
  c.keydown('ArrowUp');
  assert.equal(c.activeIndex, 2);
  c.keydown('ArrowDown');
  assert.equal(c.activeIndex, 0);
});
test('回车选中并收起', () => {
  const picked = [];
  const c = createCombobox({ options: ['甲', '乙'], onSelect: (o, i) => picked.push([o, i]) });
  c.keydown('ArrowDown');
  c.keydown('ArrowDown');
  const r = c.keydown('Enter');
  assert.equal(r.action, 'select');
  assert.equal(c.isOpen, false);
  assert.equal(c.attrs()['aria-expanded'], 'false');
  assert.deepEqual(picked, [['乙', 1]]);
});
test('Esc 关闭但保留选中', () => {
  const c = createCombobox({ options: ['甲', '乙'] });
  c.keydown('ArrowDown');
  c.keydown('ArrowDown');
  c.keydown('Enter');
  c.open();
  c.keydown('Escape');
  assert.equal(c.isOpen, false);
  assert.equal(c.selectedIndex, 1);
});
test('Tab 不拦截，只收起', () => {
  const c = createCombobox({ options: ['甲'] });
  c.open();
  const r = c.keydown('Tab');
  assert.equal(r.preventDefault, false);
  assert.equal(c.isOpen, false);
});
test('未展开时 Esc 不处理', () => {
  const c = createCombobox({ options: ['甲'] });
  const r = c.keydown('Escape');
  assert.equal(r.handled, false);
});
test('首字母跳转', () => {
  const c = createCombobox({ options: ['apple', 'banana', 'cherry'] });
  const r = c.keydown('b');
  assert.equal(c.activeIndex, 1);
  assert.equal(r.action, 'move');
});
test('onOpenChange 只在状态变化时触发', () => {
  const states = [];
  const c = createCombobox({ options: ['甲'], onOpenChange: (o) => states.push(o) });
  c.open();
  c.open();
  c.close();
  assert.deepEqual(states, [true, false]);
});
test('无选项时按键不报错', () => {
  const c = createCombobox({ options: [] });
  assert.equal(c.keydown('ArrowDown').handled, true);
  assert.equal(c.keydown('Enter').action, 'noop');
});

// —— 审计扫描与达标率 ——
test('键盘可达率：应可达数为分母', () => {
  const page = {
    widgets: [
      { id: 'native', tag: 'button' },
      { id: 'div', tag: 'div', role: 'combobox', keys: [], attrs: { 'aria-expanded': 'false' } },
      { id: 'decor', tag: 'div' }, // 纯展示，不计入分母
    ],
  };
  const { rates, violations } = auditPage(page);
  assert.equal(rates.keyboard, 0.5);
  assert.equal(violations.filter((v) => v.code === 'keyboard-gap').length, 1);
});
test('键盘可达率按实际可达数算，不按“看起来可聚焦”', () => {
  const page = {
    widgets: [
      { id: 'r', tag: 'div', role: 'button', tabIndex: 0, keys: ['ArrowDown', 'ArrowUp', 'Enter', 'Escape', 'Tab'] },
      { id: 'hidden', tag: 'div', role: 'button', tabIndex: -1, keys: ['ArrowDown', 'ArrowUp', 'Enter', 'Escape', 'Tab'] },
    ],
  };
  assert.equal(auditPage(page).rates.keyboard, 0.5);
});
test('原生控件不计入键盘映射缺失', () => {
  const { missingKeys } = widgetKeyboardAttrs({ tag: 'button' });
  assert.deepEqual(missingKeys, []);
  assert.equal(isInteractiveElement({ tag: 'div' }), false);
  assert.equal(isInteractiveElement({ tag: 'div', role: 'presentation' }), false);
  assert.equal(isInteractiveElement({ tag: 'div', role: 'button' }), true);
  assert.equal(isInteractiveElement({ tag: 'a' }), true);
});

// —— 反例：全加 tabindex=0 ——
test('给非交互元素硬加 tabindex 会报出', () => {
  const { violations } = auditPage({
    widgets: [
      { id: 'decor', tag: 'div', tabIndex: 0 },
      { id: 'img', tag: 'div', role: 'presentation', tabIndex: 0 },
    ],
  });
  const v = violations.filter((x) => x.code === 'tabindex-inflation');
  assert.deepEqual(v.map((x) => x.id), ['decor', 'img']);
});
test('键盘可达率不因硬加 tabindex 而虚高', () => {
  // 只有 1 个真正需要键盘的控件；硬加 tabindex 的装饰元素不进分母
  const { rates } = auditPage({
    widgets: [
      { id: 'city', tag: 'div', role: 'combobox', tabIndex: 0, attrs: { 'aria-expanded': 'false' }, keys: [] },
      { id: 'decor', tag: 'div', tabIndex: 0 },
    ],
  });
  assert.equal(rates.keyboard, 1);
});
test('错误覆盖率：关联数除以总输入框', () => {
  const { rates } = auditPage({
    fields: [
      { id: 'ok', error: '必填', errorId: 'ok-error', describedBy: 'ok-error' },
      { id: 'bad', error: '必填', errorId: 'bad-error', describedBy: '' },
    ],
  });
  assert.equal(rates.errorCoverage, 0.5);
});
test('焦点正确率：正确返回次数除以打开次数', () => {
  const { rates } = auditPage({ dialogs: [{ id: 'd', opens: 3, correctReturns: 2 }] });
  assert.ok(Math.abs(rates.focus - 2 / 3) < 1e-9);
});
test('三项都满则无违规', () => {
  const { violations, rates } = auditPage({
    dialogs: [{ id: 'd', opens: 1, correctReturns: 1 }],
    fields: [{ id: 'f', error: '必填', errorId: 'f-error', describedBy: 'f-error' }],
    widgets: [{ id: 'w', tag: 'button', keys: ['ArrowDown', 'ArrowUp', 'Enter', 'Escape', 'Tab'], attrs: { 'aria-expanded': 'false' }, role: 'combobox' }],
  });
  assert.equal(violations.length, 0);
  assert.deepEqual(rates, { keyboard: 1, errorCoverage: 1, focus: 1 });
});
test('同一快照两次扫描得到相同清单', () => {
  const page = {
    dialogs: [{ id: 'd2', opens: 2, correctReturns: 0 }, { id: 'd1', opens: 1, correctReturns: 0 }],
    fields: [{ id: 'f', error: null, errorId: 'x' }],
    widgets: [{ id: 'w2', tag: 'div' }, { id: 'w1', tag: 'div' }],
  };
  const a = auditPage(page);
  const b = auditPage(page);
  assert.deepEqual(a.violations, b.violations);
  assert.deepEqual(a.rates, b.rates);
});
test('扫描不修改输入', () => {
  const page = { dialogs: [{ id: 'd', opens: 1 }], fields: [], widgets: [{ id: 'w', tag: 'div', keys: ['Tab'] }] };
  const copy = JSON.parse(JSON.stringify(page));
  auditPage(page);
  assert.deepEqual(page, copy);
});
test('空页面视为无漏', () => {
  const { violations, rates } = auditPage({});
  assert.deepEqual(violations, []);
  assert.deepEqual(rates, { keyboard: 1, errorCoverage: 1, focus: 1 });
});
test('低于验收线列出指标', () => {
  assert.deepEqual(failingMetrics({ keyboard: 0.9, errorCoverage: 1, focus: 0.5 }, { keyboard: 0.95, focus: 0.8 }), ['keyboard', 'focus']);
  assert.equal(meetsThreshold(0.95, 0.95), true);
});

// —— 优先级与改造方式 ——
test('优先级按影响面乘严重度，不按扣分', () => {
  const light = rankRepairs([{ id: 'low', affectedShare: 0.4, severity: 1 }, { id: 'high', affectedShare: 0.2, severity: 4 }]);
  assert.equal(light[0].id, 'high');
  assert.equal(repairPriority({ affectedShare: 0.3, severity: 2 }), 0.6);
});
test('改造方式先比选择器数量再比漏检风险', () => {
  const ranked = compareRemediations([
    { id: 'native', selectors: 8, missRisk: 0 },
    { id: 'patch', selectors: 2, missRisk: 3 },
  ]);
  assert.equal(ranked[0].id, 'patch');
});
test('补 role 与事件的控件仍要过键盘检查', () => {
  const { missingKeys, reachable } = widgetKeyboardAttrs({ tag: 'div', tabIndex: 0, keys: ['Enter', 'Escape', 'Tab'] });
  assert.deepEqual(missingKeys, ['ArrowDown', 'ArrowUp']);
  assert.equal(reachable, true);
});
