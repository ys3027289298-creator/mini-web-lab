
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { topoSort, findCycle, splitChunks, estimateGzip } from '../src/build.mjs';

test('拓扑排序无环', () => {
  const r = topoSort({ a: ['b'], b: ['c'], c: [] });
  assert.equal(r.ok, true);
  assert.deepEqual(r.order, ['a', 'b', 'c']);
});
test('独立节点也排序', () => {
  const r = topoSort({ a: [], b: [] });
  assert.equal(r.order.length, 2);
});
test('有环时返回环成员', () => {
  const r = topoSort({ a: ['b'], b: ['a'] });
  assert.equal(r.ok, false);
  assert.ok(r.cyclic.includes('a'));
});
test('找环返回路径', () => {
  const c = findCycle({ a: ['b'], b: ['c'], c: ['a'] });
  assert.ok(c && c.length >= 2);
});
test('无环返回 null', () => {
  assert.equal(findCycle({ a: ['b'], b: [] }), null);
});
test('按依赖分块', () => {
  const chunks = splitChunks([
    { name: 'x', deps: ['y'], size: 10 },
    { name: 'y', deps: [], size: 20 },
  ]);
  assert.ok(chunks.length >= 1);
});
test('超过上限开新块', () => {
  const chunks = splitChunks([
    { name: 'a', deps: [], size: 1 },
    { name: 'b', deps: [], size: 1 },
    { name: 'c', deps: [], size: 1 },
    { name: 'd', deps: [], size: 1 },
  ], { maxChunk: 2 });
  assert.ok(chunks.length >= 2);
});
test('gzip 估算按熵', () => {
  assert.equal(estimateGzip(1000, 0.5), 500);
});
test('gzip 非法参数', () => {
  assert.equal(estimateGzip(-1), -1);
});
