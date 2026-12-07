
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { map, tone, stale, aggregate } from '../src/status.mjs';

test('已知状态映射', () => {
  assert.equal(map('done', { done: { key: 'done' } }).key, 'done');
});
test('未知状态给兜底', () => {
  assert.equal(map('x', {}).key, 'unknown');
});
test('成功语气为正向', () => {
  assert.equal(tone('done'), 'positive');
});
test('失败语气为负向', () => {
  assert.equal(tone('fail'), 'negative');
});
test('等待语气为警告', () => {
  assert.equal(tone('pending'), 'warning');
});
test('未知名词为中性', () => {
  assert.equal(tone('zzz'), 'neutral');
});
test('过期状态被标记', () => {
  assert.equal(stale({ at: 0 }, 999999).stale, true);
});
test('新鲜状态不标记', () => {
  assert.equal(stale({ at: 100 }, 200).stale, false);
});
test('任一失败则整体失败', () => {
  assert.equal(aggregate([{ key: 'done' }, { key: 'fail' }]).overall, 'fail');
});
test('有等待则整体等待', () => {
  assert.equal(aggregate([{ key: 'done' }, { key: 'pending' }]).overall, 'pending');
});
test('全成功则整体成功', () => {
  assert.equal(aggregate([{ key: 'done' }, { key: 'ok' }]).overall, 'ok');
});
