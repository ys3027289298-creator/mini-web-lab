
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chooseFormat, pickSize, placeholder, shouldLoad, estimateBytes } from '../src/image.mjs';

test('支持 avif 且是照片', () => {
  assert.equal(chooseFormat({ supportsAvif: true, supportsWebp: true, isPhoto: true }), 'avif');
});
test('支持 avif 但是图标', () => {
  assert.equal(chooseFormat({ supportsAvif: true, supportsWebp: true, isPhoto: false }), 'webp');
});
test('只支持 webp', () => {
  assert.equal(chooseFormat({ supportsAvif: false, supportsWebp: true, isPhoto: true }), 'webp');
});
test('都不支持退回 jpeg', () => {
  assert.equal(chooseFormat({ supportsAvif: false, supportsWebp: false, isPhoto: true }), 'jpeg');
});

test('按 dpr 取尺寸', () => {
  assert.equal(pickSize(100, 2, [100, 200, 400]), 200);
});
test('dpr 封顶 2', () => {
  assert.equal(pickSize(100, 3, [100, 200, 400]), 200);
});
test('超过最大档取最大', () => {
  assert.equal(pickSize(500, 2, [100, 200, 400]), 400);
});
test('无可用尺寸返回 null', () => {
  assert.equal(pickSize(100, 1, []), null);
});

test('占位给出宽高比', () => {
  assert.equal(placeholder({ width: 200, height: 100 }).ratio, 0.5);
});
test('占位带样式', () => {
  assert.ok(placeholder({ width: 100, height: 100 }).style.includes('aspect-ratio'));
});

test('近距离要加载', () => {
  assert.equal(shouldLoad(100), true);
});
test('远距离不加载', () => {
  assert.equal(shouldLoad(500), false);
});

test('avif 最省', () => {
  assert.ok(estimateBytes(1000, 'avif') < estimateBytes(1000, 'webp'));
});
test('未知格式返回 -1', () => {
  assert.equal(estimateBytes(1000, 'gif'), -1);
});
