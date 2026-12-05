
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
