
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  percentile,
  median,
  q3,
  canAct,
  actionableShare,
  shareUnder,
} from '../src/dwell.mjs';

const SEC = 1000;

test('中位数取排序后中间值，乱序输入不影响结果', () => {
  assert.equal(median([3 * SEC, 1.8 * SEC, 2 * SEC]), 2 * SEC);
});

test('偶数样本中位数走线性插值', () => {
  assert.equal(median([1 * SEC, 2 * SEC]), 1.5 * SEC);
});

test('四分位走线性插值', () => {
  // 四个样本，Q3 位于 index 2.25
  const samples = [1 * SEC, 2 * SEC, 3 * SEC, 4 * SEC];
  assert.equal(q3(samples), 3.25 * SEC);
});

test('空数组分位数为 null，占比为零而不是 NaN', () => {
  assert.equal(percentile([], 0.5), null);
  assert.equal(actionableShare([], 3 * SEC), 0);
  assert.equal(shareUnder([], 3 * SEC), 0);
});

test('p 越界收敛到两端', () => {
  assert.equal(percentile([1, 2, 3], 0), 1);
  assert.equal(percentile([1, 2, 3], 1), 3);
});

test('1.8 秒不够勾选：完成一次勾选按 3 秒计，判定为不能动作', () => {
  assert.equal(canAct(1.8 * SEC, 3 * SEC), false);
  assert.equal(canAct(3 * SEC, 3 * SEC), true);
});

test('可动作占比：只有一个样本超过勾选耗时', () => {
  const samples = [1.8 * SEC, 2 * SEC, 5 * SEC];
  assert.equal(actionableShare(samples, 3 * SEC), 1 / 3);
});

test('不到 3 秒离开的占比，对应四分之三用户快速离开', () => {
  const samples = [1 * SEC, 1.8 * SEC, 2.4 * SEC, 4 * SEC];
  assert.equal(shareUnder(samples, 3 * SEC), 0.75);
});

test('改造后停留 2.4 秒仍然不够勾选，说明进来的人还是没找到想找的', () => {
  assert.equal(canAct(2.4 * SEC, 3 * SEC), false);
});
