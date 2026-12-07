
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { widths, sort, empty } from '../src/grid.mjs';

test('固定列用设定宽度', () => {
  assert.equal(widths([{ name: 'a', fixed: true, width: 200 }], 500)[0].width, 200);
});
test('弹性列均分剩余', () => {
  const r = widths([{ name: 'a', fixed: true, width: 200 }, { name: 'b' }, { name: 'c' }], 500);
  assert.equal(r[1].width, 150);
});
test('剩余不足时为零', () => {
  const r = widths([{ name: 'a', fixed: true, width: 900 }, { name: 'b' }], 100);
  assert.equal(r[1].width, 0);
});
test('单列升序', () => {
  assert.deepEqual(sort([{ x: 2 }, { x: 1 }], [{ name: 'x' }]).map((r) => r.x), [1, 2]);
});
test('单列降序', () => {
  assert.deepEqual(sort([{ x: 1 }, { x: 2 }], [{ name: 'x', desc: true }]).map((r) => r.x), [2, 1]);
});
test('多列按先后', () => {
  const r = sort([{ a: 1, b: 2 }, { a: 1, b: 1 }], [{ name: 'a' }, { name: 'b' }]);
  assert.equal(r[0].b, 1);
});
test('加载中', () => {
  assert.equal(empty(true, 0), 'loading');
});
test('空态', () => {
  assert.equal(empty(false, 0), 'empty');
});
test('就绪', () => {
  assert.equal(empty(false, 3), 'ready');
});
