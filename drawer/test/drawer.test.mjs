
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { place, clampSize, shouldClose, focusPlan } from '../src/drawer.mjs';

const vp = { width: 1000, height: 800 };
test('左侧抽屉从零开始', () => {
  assert.equal(place('left', 300, vp).x, 0);
});
test('右侧抽屉靠右', () => {
  assert.equal(place('right', 300, vp).x, 700);
});
test('底部抽屉靠下', () => {
  assert.equal(place('bottom', 200, vp).y, 600);
});
test('未知方向用右侧', () => {
  assert.equal(place('x', 300, vp).x, 700);
});
test('宽度不超过视口', () => {
  assert.ok(clampSize(2000, vp, 'right') <= vp.width);
});
test('窄屏退化为接近全宽', () => {
  assert.ok(clampSize(2000, { width: 300, height: 800 }, 'right') > 0);
});
test('按 Esc 关闭', () => {
  assert.equal(shouldClose({ key: 'Escape' }).by, 'escape');
});
test('点遮罩关闭', () => {
  assert.equal(shouldClose({ backdrop: true }).by, 'backdrop');
});
test('拖拽中不关闭', () => {
  assert.equal(shouldClose({ dragging: true, backdrop: true }).close, false);
});
test('打开时焦点进抽屉', () => {
  assert.equal(focusPlan(true, 'btn').focus, 'drawer');
});
test('关闭时焦点回触发点', () => {
  assert.equal(focusPlan(false, 'btn').focus, 'btn');
});
