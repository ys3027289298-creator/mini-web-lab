
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveTokens, resolveVar, luminance, contrast, meetsAA, invertLightness } from '../src/theme.mjs';

test('覆盖覆盖基础 token', () => {
  assert.deepEqual(resolveTokens({ a: 1, b: 2 }, { b: 3 }), { a: 1, b: 3 });
});
test('解析一级引用', () => {
  assert.equal(resolveVar({ c: '#fff' }, 'var(--c)'), '#fff');
});
test('解析链式引用', () => {
  assert.equal(resolveVar({ a: 'var(--b)', b: '#000' }, 'var(--a)'), '#000');
});
test('断链原样返回', () => {
  assert.equal(resolveVar({}, 'var(--x)'), 'var(--x)');
});
test('普通值原样返回', () => {
  assert.equal(resolveVar({}, '#123456'), '#123456');
});
test('白色亮度为 1', () => {
  assert.ok(Math.abs(luminance('#ffffff') - 1) < 1e-6);
});
test('黑色亮度为 0', () => {
  assert.ok(Math.abs(luminance('#000000')) < 1e-9);
});
test('非法色值返回 -1', () => {
  assert.equal(luminance('red'), -1);
});
test('黑白对比度 21', () => {
  assert.ok(Math.abs(contrast('#000000', '#ffffff') - 21) < 0.01);
});
test('同色对比度 1', () => {
  assert.ok(Math.abs(contrast('#888888', '#888888') - 1) < 1e-9);
});
test('深色文字浅底满足 AA', () => {
  assert.equal(meetsAA('#000000', '#ffffff'), true);
});
test('浅灰文字白底不满足 AA', () => {
  assert.equal(meetsAA('#cccccc', '#ffffff'), false);
});
test('大字门槛更低', () => {
  assert.equal(meetsAA('#949494', '#ffffff', true), true);
  assert.equal(meetsAA('#949494', '#ffffff', false), false);
});
test('反转色值', () => {
  assert.equal(invertLightness('#000000'), '#ffffff');
});
test('反转非法值返回 null', () => {
  assert.equal(invertLightness('nope'), null);
});

// ---------------------------------------------------------------------------
// 新增：三档字号阈值、预设解析、渲染确定性
// ---------------------------------------------------------------------------
import {
  THEME_PRESETS, resolveTheme, resolveColorTable, toggleThemeName,
  contrastThreshold, LARGE_TEXT_PX, BODY_TEXT_PX, WCAG_CONTRAST,
} from '../src/theme.mjs';

test('字号阈值：18px 以下 4.5，18px 及以上 3.0', () => {
  assert.equal(contrastThreshold(12), 4.5);
  assert.equal(contrastThreshold(17.9), 4.5);
  assert.equal(contrastThreshold(18), 3);
  assert.equal(contrastThreshold(28), 3);
  assert.equal(contrastThreshold('abc'), null);
  assert.equal(contrastThreshold(-1), null);
  assert.equal(BODY_TEXT_PX, 18);
  assert.ok(LARGE_TEXT_PX >= BODY_TEXT_PX);
  assert.deepEqual(WCAG_CONTRAST, { BODY_TEXT: 4.5, LARGE_TEXT: 3 });
});

test('resolveTheme 从固定预设解析，未知主题报错', () => {
  const light = resolveTheme('light');
  assert.equal(light['color-bg'], '#ffffff');
  assert.equal(light['color-primary'], '#2563eb');
  const dark = resolveTheme('dark');
  assert.equal(dark['color-bg'], '#0f1115');
  assert.throws(() => resolveTheme('sepia'), /未知主题/);
});

test('resolveTheme 两次同输入逐字段相同', () => {
  assert.equal(JSON.stringify(resolveTheme('light')), JSON.stringify(resolveTheme('light')));
  assert.equal(JSON.stringify(resolveTheme('dark')), JSON.stringify(resolveTheme('dark')));
});

test('resolveTheme 不修改预设表', () => {
  const before = JSON.stringify(THEME_PRESETS.light);
  const r = resolveTheme('light');
  r['color-bg'] = '#000';
  assert.equal(JSON.stringify(THEME_PRESETS.light), before);
});

test('overrides 只影响返回副本', () => {
  const r = resolveTheme('light', { overrides: { 'color-bg': '#101010' } });
  assert.equal(r['color-bg'], '#101010');
  assert.equal(THEME_PRESETS.light['color-bg'], '#ffffff');
});

test('toggleThemeName 来回切换', () => {
  assert.equal(toggleThemeName('light'), 'dark');
  assert.equal(toggleThemeName('dark'), 'light');
  assert.equal(toggleThemeName(toggleThemeName(toggleThemeName('light'))), 'dark');
});

test('resolveColorTable 解析全部 var 引用', () => {
  const table = resolveColorTable({ a: 'var(--b)', b: '#123456' });
  assert.equal(table.a, '#123456');
  assert.equal(table.b, '#123456');
});

test('语句级阈值：contrastThreshold 是唯一入口', () => {
  assert.equal(contrastThreshold(28), 3);
  assert.equal(contrastThreshold(14), 4.5);
});
