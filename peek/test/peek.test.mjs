
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PEEK_RATIO_THRESHOLD,
  peekWidth,
  peekRatio,
  hasPeek,
  firstScreen,
  clippedTagHint,
} from '../src/peek.mjs';

test('露出宽度等于容器减去已显示部分', () => {
  assert.equal(peekWidth(375, 360), 15);
});

test('已显示部分超出容器时露出宽度归零，不为负', () => {
  assert.equal(peekWidth(375, 400), 0);
});

test('露出比例按单个标签宽度归一化', () => {
  assert.equal(peekRatio(375, 360, 100), 0.15);
});

test('标签宽度非法时比例为零而不是 NaN', () => {
  assert.equal(peekRatio(375, 360, 0), 0);
});

test('正好 15% 算有提示', () => {
  assert.equal(hasPeek(375, 360, 100), true);
  assert.equal(PEEK_RATIO_THRESHOLD, 0.15);
});

test('低于 15% 等于没有提示', () => {
  // 露出 14px、标签 100px → 14%
  assert.equal(hasPeek(374, 360, 100), false);
});

test('阈值可被调用方覆盖', () => {
  assert.equal(hasPeek(374, 360, 100, { threshold: 0.1 }), true);
});

test('第一屏只完整放下三个标签，第四个被截断', () => {
  const layout = firstScreen([100, 100, 100, 100, 100], 360);
  assert.equal(layout.fullyVisible, 3);
  assert.equal(layout.clippedIndex, 3);
  assert.equal(layout.usedWidth, 300);
  assert.equal(layout.peek, 60);
});

test('全部放得下时没有截断位', () => {
  const layout = firstScreen([100, 100], 360);
  assert.equal(layout.clippedIndex, -1);
});

test('截断标签露出比例不足时判定为无提示，对应用户不知道右侧还有东西', () => {
  // 前三个标签占 346，容器 360，第四个宽 100 → 露出 14%
  const r = clippedTagHint([100, 120, 126, 100], 360);
  assert.equal(r.clippedIndex, 3);
  assert.equal(r.ratio, 0.14);
  assert.equal(r.hint, false);
});

test('截断标签露出比例达到阈值时给出提示', () => {
  const r = clippedTagHint([100, 100, 100, 100], 360);
  assert.equal(r.ratio, 0.6);
  assert.equal(r.hint, true);
});

test('没有截断时提示为否，比例为零', () => {
  const r = clippedTagHint([100, 100], 360);
  assert.equal(r.hint, false);
  assert.equal(r.ratio, 0);
});
