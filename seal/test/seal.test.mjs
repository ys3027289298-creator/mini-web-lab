
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { place, acrossPages, overlap, layer } from '../src/seal.mjs';

const page = { width: 600, height: 800 };
test('正常放置', () => {
  assert.equal(place({ x: 100, y: 100, width: 100, height: 100 }, page).ok, true);
});
test('超出右下被夹回', () => {
  const r = place({ x: 590, y: 790, width: 100, height: 100 }, page);
  assert.ok(r.x + 100 <= page.width);
});
test('超出左上被夹回', () => {
  const r = place({ x: -50, y: -50, width: 100, height: 100 }, page);
  assert.ok(r.x >= 20);
});
test('章比页大被拒', () => {
  assert.equal(place({ x: 0, y: 0, width: 999, height: 999 }, page).reason, 'too_large');
});
test('骑缝要两页', () => {
  assert.equal(acrossPages({ x: 0, y: 0, width: 100, height: 100 }, { pages: 1 }).reason, 'need_two_pages');
});
test('骑缝每页一半', () => {
  const r = acrossPages({ x: 0, y: 0, width: 100, height: 100 }, { pages: 2 });
  assert.equal(r.parts[0].width, 50);
});
test('骑缝第二页偏移为零', () => {
  const r = acrossPages({ x: 0, y: 0, width: 100, height: 100 }, { pages: 2 });
  assert.equal(r.parts[1].offsetX, 0);
});
test('重叠被识别', () => {
  assert.equal(overlap({ x: 0, y: 0, width: 100, height: 100 }, { x: 10, y: 10, width: 100, height: 100 }).overlapped, true);
});
test('距离够不重叠', () => {
  assert.equal(overlap({ x: 0, y: 0, width: 100, height: 100 }, { x: 500, y: 500, width: 100, height: 100 }).overlapped, false);
});
test('压住关键区域被指出', () => {
  const r = layer({ x: 0, y: 0, width: 100, height: 100 }, [{ x: 10, y: 10, width: 100, height: 100 }]);
  assert.equal(r.ok, false);
});
test('不压关键区域', () => {
  assert.equal(layer({ x: 0, y: 0, width: 100, height: 100 }, []).ok, true);
});
