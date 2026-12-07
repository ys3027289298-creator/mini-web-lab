import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAnchor, cropRect, normalizeSize } from '../src/avatar.mjs';

// 一条具体的反例：400×300 的图，人脸在右侧（x=200..300），按中心裁会切掉半张脸。
const FACE_RIGHT = { width: 400, height: 300, face: { x: 200, y: 100, width: 100, height: 100 } };

test('没有人脸时锚点退回中心', () => {
  const a = normalizeAnchor({ width: 400, height: 300 });
  assert.deepEqual(a, { ok: true, anchorX: 0.5, anchorY: 0.5, source: 'center' });
});

test('有人脸时锚点由人脸中心定出', () => {
  const a = normalizeAnchor(FACE_RIGHT);
  assert.equal(a.source, 'face');
  assert.equal(a.anchorX, 0.625); // (200 + 100/2) / 400
  assert.equal(a.anchorY, 0.5);
});

test('人脸贴边时锚点夹在 [0,1]，不越界', () => {
  const a = normalizeAnchor({ width: 400, height: 300, face: { x: 380, y: 0, width: 40, height: 40 } });
  assert.ok(a.anchorX <= 1 && a.anchorX >= 0);
  assert.ok(a.anchorY <= 1 && a.anchorY >= 0);
});

test('人脸框为零宽（检测失败）按中心', () => {
  const a = normalizeAnchor({ width: 400, height: 300, face: { x: 10, y: 10, width: 0, height: 0 } });
  assert.equal(a.source, 'center');
});

test('宽高非法返回错误而不是裁剪', () => {
  assert.equal(normalizeAnchor({ width: 0, height: 100 }).ok, false);
  assert.equal(normalizeAnchor({ width: 100, height: -1 }).ok, false);
});

test('裁剪框是正方形，边长取短边', () => {
  const r = cropRect(FACE_RIGHT);
  assert.equal(r.ok, true);
  assert.equal(r.width, 300);
  assert.equal(r.height, 300);
});

test('裁剪框不越出原图', () => {
  const r = cropRect({ width: 400, height: 300, face: { x: 390, y: 0, width: 10, height: 10 } });
  assert.ok(r.x >= 0 && r.x + r.width <= 400);
  assert.ok(r.y >= 0 && r.y + r.height <= 300);
});

test('有人脸时裁剪锚点跟着人脸，不是中心', () => {
  const face = cropRect(FACE_RIGHT);
  const center = cropRect({ width: 400, height: 300 });
  assert.notEqual(face.x, center.x); // 人脸在右，框也往右偏
  assert.ok(face.x > center.x);
});

test('没有人脸时裁剪框居中', () => {
  const r = cropRect({ width: 400, height: 300 });
  assert.equal(r.x, 50);
  assert.equal(r.y, 0);
});

test('同一输入两次裁剪结果逐字段相同', () => {
  assert.deepEqual(cropRect(FACE_RIGHT), cropRect(FACE_RIGHT));
});

test('上报尺寸取不小于目标的最小档', () => {
  assert.equal(normalizeSize(700, [256, 512, 1024], 512).width, 512);
});

test('目标超过所有档时取最大档', () => {
  assert.equal(normalizeSize(2000, [256, 512], 1024).width, 512);
});

test('没有档位时保留原边长，不做隐式缩放', () => {
  const r = normalizeSize(300, [], 512);
  assert.equal(r.width, 300);
  assert.equal(r.tier, null);
});

test('非法边长返回错误', () => {
  assert.equal(normalizeSize(0, [256]).ok, false);
});
