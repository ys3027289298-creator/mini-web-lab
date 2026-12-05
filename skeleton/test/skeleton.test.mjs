
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldShow, shape, blockHeight, flickerGuard } from '../src/skeleton.mjs';

test('加载中且够久显示', () => {
  assert.equal(shouldShow({ loading: true, waitedMs: 400 }).show, true);
});
test('加载中但太快不显示', () => {
  assert.equal(shouldShow({ loading: true, waitedMs: 100 }).reason, 'too_fast');
});
test('内容就绪但没到最短时间仍显示', () => {
  assert.equal(shouldShow({ loading: false, contentReady: true, waitedMs: 100 }).reason, 'min_time');
});
test('内容就绪且超过最短时间隐藏', () => {
  assert.equal(shouldShow({ loading: false, contentReady: true, waitedMs: 500 }).show, false);
});
test('未加载完也不显示', () => {
  assert.equal(shouldShow({ loading: false }).show, false);
});
test('形状默认三行', () => {
  assert.equal(shape(null).rows, 3);
});
test('按真实条数给块数', () => {
  assert.equal(shape({ items: 5 }).rows, 5);
});
test('块数有上限', () => {
  assert.equal(shape({ items: 100 }).rows, 10);
});
test('超出上限时比例小于一', () => {
  assert.ok(shape({ items: 100 }).ratio < 1);
});
test('高度含间距', () => {
  assert.equal(blockHeight(20, 3, 8), 76);
});
test('单行无间距', () => {
  assert.equal(blockHeight(20, 1, 8), 20);
});
test('超过闪烁阈值', () => {
  assert.equal(flickerGuard(300), true);
});
test('未超阈值', () => {
  assert.equal(flickerGuard(100), false);
});
