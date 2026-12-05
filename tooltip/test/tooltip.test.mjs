
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { place, createTimer, truncate } from '../src/tooltip.mjs';

const vp = { w: 1000, h: 800 };
test('默认放上方', () => {
  const r = place({ x: 400, y: 400, w: 100, h: 30 }, { w: 80, h: 40 }, vp);
  assert.equal(r.side, 'top');
});
test('上方放不下翻到下方', () => {
  const r = place({ x: 400, y: 10, w: 100, h: 30 }, { w: 80, h: 40 }, vp);
  assert.equal(r.side, 'bottom');
});
test('水平夹在视口内', () => {
  const r = place({ x: 0, y: 400, w: 10, h: 10 }, { w: 200, h: 40 }, vp);
  assert.ok(r.x >= 0);
});
test('右侧超出夹住', () => {
  const r = place({ x: 980, y: 400, w: 10, h: 10 }, { w: 200, h: 40 }, vp);
  assert.ok(r.x + 200 <= vp.w);
});
test('居中计算', () => {
  const r = place({ x: 400, y: 400, w: 100, h: 30 }, { w: 80, h: 40 }, vp);
  assert.equal(r.x, 410);
});
test('延迟前不可见', () => {
  let t = 0;
  const tm = createTimer({ now: () => t });
  tm.enter();
  assert.equal(tm.visible(), false);
});
test('延迟后可见', () => {
  let t = 0;
  const tm = createTimer({ now: () => t });
  tm.enter();
  t = 300;
  assert.equal(tm.visible(), true);
});
test('离开立刻隐藏', () => {
  let t = 0;
  const tm = createTimer({ now: () => t });
  tm.enter();
  t = 300;
  tm.leave();
  assert.equal(tm.visible(), false);
});
test('强制隐藏', () => {
  let t = 0;
  const tm = createTimer({ now: () => t });
  tm.enter();
  t = 300;
  tm.forceHide();
  assert.equal(tm.visible(), false);
});
test('短文本不截断', () => {
  assert.equal(truncate('abc', 10).truncated, false);
});
test('长文本截断加省略号', () => {
  const r = truncate('abcdef', 3);
  assert.equal(r.text, 'abc…');
});
