
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { position, outsideClick, zIndex, maxHeight } from '../src/popover.mjs';

const vp = { width: 1000, height: 800 };
const anchor = { x: 400, y: 100, width: 100, height: 40 };
test('默认显示在下方', () => {
  assert.equal(position(anchor, { width: 200, height: 100 }, vp).flipped, false);
});
test('下方放不下则翻到上方', () => {
  const a = { x: 400, y: 700, width: 100, height: 40 };
  assert.equal(position(a, { width: 200, height: 100 }, vp).flipped, true);
});
test('水平居中', () => {
  assert.equal(position(anchor, { width: 200, height: 100 }, vp).x, 350);
});
test('靠边被夹住', () => {
  const r = position({ x: 950, y: 100, width: 100, height: 40 }, { width: 200, height: 100 }, vp);
  assert.ok(r.x + 200 <= vp.width);
});
test('点外面关闭', () => {
  assert.equal(outsideClick('other', ['pop']).close, true);
});
test('点里面不关', () => {
  assert.equal(outsideClick('pop', ['pop']).close, false);
});
test('后打开的层级更高', () => {
  assert.ok(zIndex(['a', 'b'], 'b').z > zIndex(['a', 'b'], 'a').z);
});
test('未知 id 层级最高', () => {
  assert.equal(zIndex(['a'], 'x').z, 1001);
});
test('最大高度按视口比例', () => {
  assert.equal(maxHeight(vp), 480);
});
