
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toCanvas, fitScale, mergeDirty, intersects, clip } from '../src/canvas.mjs';

test('客户端坐标转画布坐标', () => {
  const r = toCanvas(150, 120, { left: 100, top: 100, width: 500, height: 500 });
  assert.deepEqual(r, { x: 50, y: 20 });
});
test('适配缩放取较小比', () => {
  assert.equal(fitScale(100, 100, 200, 100), 1);
});
test('非法尺寸返回 -1', () => {
  assert.equal(fitScale(0, 10, 10, 10), -1);
});

test('相交矩形合并成外接矩形', () => {
  const m = mergeDirty({ x: 0, y: 0, w: 10, h: 10 }, { x: 5, y: 5, w: 10, h: 10 });
  assert.deepEqual(m, { x: 0, y: 0, w: 15, h: 15 });
});
test('不相交也能合并', () => {
  const m = mergeDirty({ x: 0, y: 0, w: 1, h: 1 }, { x: 100, y: 100, w: 1, h: 1 });
  assert.equal(m.w, 101);
});

test('相交判定', () => {
  assert.equal(intersects({ x: 0, y: 0, w: 10, h: 10 }, { x: 5, y: 5, w: 10, h: 10 }), true);
});
test('不相交判定', () => {
  assert.equal(intersects({ x: 0, y: 0, w: 10, h: 10 }, { x: 20, y: 20, w: 5, h: 5 }), false);
});
test('边界相接不算相交', () => {
  assert.equal(intersects({ x: 0, y: 0, w: 10, h: 10 }, { x: 10, y: 0, w: 5, h: 5 }), false);
});

test('完全在画布内不裁剪', () => {
  const c = clip({ x: 10, y: 10, w: 20, h: 20 }, { w: 100, h: 100 });
  assert.deepEqual(c, { x: 10, y: 10, w: 20, h: 20 });
});
test('超出右下角被裁', () => {
  const c = clip({ x: 90, y: 90, w: 20, h: 20 }, { w: 100, h: 100 });
  assert.equal(c.w, 10);
});
test('完全在外返回 null', () => {
  assert.equal(clip({ x: 200, y: 200, w: 10, h: 10 }, { w: 100, h: 100 }), null);
});
