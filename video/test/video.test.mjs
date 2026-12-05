
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickBitrate, bufferAction, resumeAt, rateSupported } from '../src/video.mjs';

const ladder = [{ kbps: 500 }, { kbps: 1500 }, { kbps: 3000 }];
test('带宽足够选最高', () => {
  assert.equal(pickBitrate(5000, ladder).kbps, 3000);
});
test('带宽不足降档', () => {
  assert.equal(pickBitrate(2000, ladder).kbps, 1500);
});
test('带宽极低取最低', () => {
  assert.equal(pickBitrate(100, ladder).kbps, 500);
});
test('空阶梯返回 null', () => {
  assert.equal(pickBitrate(1000, []), null);
});

test('缓冲不足要加载', () => {
  assert.equal(bufferAction({ bufferedSec: 5, currentSec: 3 }), 'load');
});
test('缓冲充足停加载', () => {
  assert.equal(bufferAction({ bufferedSec: 30, currentSec: 3 }), 'idle');
});
test('中间保持', () => {
  assert.equal(bufferAction({ bufferedSec: 15, currentSec: 3 }), 'hold');
});

test('中途续播', () => {
  assert.equal(resumeAt(100, 600), 100);
});
test('接近结尾从头播', () => {
  assert.equal(resumeAt(598, 600), 0);
});
test('未知时长从头播', () => {
  assert.equal(resumeAt(100, 0), 0);
});

test('常用倍速支持', () => {
  assert.equal(rateSupported(1.5), true);
});
test('过快不支持', () => {
  assert.equal(rateSupported(4), false);
});
