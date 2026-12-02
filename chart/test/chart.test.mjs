
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ticks, scaleY, scaleX, downsample } from '../src/chart.mjs';

test('产生整齐刻度', () => {
  const t = ticks(0, 100, 5);
  assert.ok(t.length >= 4);
  assert.equal(t[0] % 20, 0);
});
test('刻度在范围内', () => {
  const t = ticks(0, 100);
  assert.ok(t.every((v) => v >= 0 && v <= 100));
});
test('非法范围返回空', () => {
  assert.deepEqual(ticks(10, 10), []);
});

test('最小值映射到高度', () => {
  assert.equal(scaleY(0, { min: 0, max: 100, height: 200 }), 200);
});
test('最大值映射到 0', () => {
  assert.equal(scaleY(100, { min: 0, max: 100, height: 200 }), 0);
});
test('中间值居中', () => {
  assert.equal(scaleY(50, { min: 0, max: 100, height: 200 }), 100);
});

test('首点 x 为 0', () => {
  assert.equal(scaleX(0, { n: 5, width: 400 }), 0);
});
test('末点 x 为宽度', () => {
  assert.equal(scaleX(4, { n: 5, width: 400 }), 400);
});
test('单点返回 0', () => {
  assert.equal(scaleX(0, { n: 1, width: 400 }), 0);
});

test('点数少不采样', () => {
  assert.equal(downsample([{ v: 1 }, { v: 2 }], 10).length, 2);
});
test('点数多则采样', () => {
  const pts = Array.from({ length: 100 }, (_, i) => ({ v: i }));
  assert.equal(downsample(pts, 10).length, 10);
});
test('保留极值', () => {
  const pts = Array.from({ length: 100 }, (_, i) => ({ v: i === 50 ? 999 : i }));
  const d = downsample(pts, 10);
  assert.ok(d.some((x) => x.v === 999));
});
