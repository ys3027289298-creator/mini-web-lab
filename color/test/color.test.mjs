
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, toHex, mix, lightness, shade } from '../src/color.mjs';

test('解析三位十六进制', () => {
  assert.deepEqual(parse('#f00'), { r: 255, g: 0, b: 0, a: 1 });
});
test('解析六位十六进制', () => {
  assert.deepEqual(parse('#00ff00'), { r: 0, g: 255, b: 0, a: 1 });
});
test('解析 rgb', () => {
  assert.deepEqual(parse('rgb(1,2,3)'), { r: 1, g: 2, b: 3, a: 1 });
});
test('解析带透明度的 rgba', () => {
  assert.equal(parse('rgba(1,2,3,0.5)').a, 0.5);
});
test('非法输入返回 null', () => {
  assert.equal(parse('red'), null);
});
test('转回十六进制', () => {
  assert.equal(toHex({ r: 255, g: 0, b: 0 }), '#ff0000');
});
test('越界分量被夹住', () => {
  assert.equal(toHex({ r: 300, g: -5, b: 0 }), '#ff0000');
});
test('混色中点', () => {
  const c = mix(parse('#000'), parse('#fff'), 0.5);
  assert.equal(c.r, 127.5);
});
test('混色两头', () => {
  assert.equal(mix(parse('#000'), parse('#fff'), 0).r, 0);
});
test('白色亮度接近 1', () => {
  assert.ok(Math.abs(lightness(parse('#fff')) - 1) < 1e-6);
});
test('黑色亮度接近 0', () => {
  assert.ok(lightness(parse('#000')) < 1e-9);
});
test('提亮变浅', () => {
  assert.equal(shade(parse('#000'), 0.5), '#808080');
});
test('压暗变深', () => {
  assert.equal(shade(parse('#fff'), -0.5), '#808080');
});
