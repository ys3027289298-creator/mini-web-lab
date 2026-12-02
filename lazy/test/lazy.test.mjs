
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLazyLoader } from '../src/lazy.mjs';

test('加载并缓存', async () => {
  let calls = 0;
  const l = createLazyLoader({ load: async (k) => { calls++; return k.toUpperCase(); } });
  assert.equal(await l.loadOnce('a'), 'A');
  assert.equal(await l.loadOnce('a'), 'A');
  assert.equal(calls, 1);
});
test('并发去重', async () => {
  let calls = 0;
  const l = createLazyLoader({ load: async () => { calls++; await new Promise(r => setTimeout(r, 5)); return 1; } });
  await Promise.all([l.loadOnce('x'), l.loadOnce('x')]);
  assert.equal(calls, 1);
});
test('失败可重试并记录次数', async () => {
  const l = createLazyLoader({ load: async () => { throw new Error('net'); } });
  await assert.rejects(() => l.loadOnce('k'));
  assert.equal(l.failureCount('k'), 1);
  await assert.rejects(() => l.loadOnce('k'));
  assert.equal(l.failureCount('k'), 2);
});
test('失败后成功会清空失败计数', async () => {
  let n = 0;
  const l = createLazyLoader({ load: async () => { if (n++ === 0) throw new Error('x'); return 'ok'; } });
  await assert.rejects(() => l.loadOnce('k'));
  assert.equal(await l.loadOnce('k'), 'ok');
  assert.equal(l.failureCount('k'), 0);
});
test('进入预取边界才加载', () => {
  const l = createLazyLoader({ load: async () => 1, prefetchMargin: 200 });
  assert.equal(l.shouldLoad(150), true);
  assert.equal(l.shouldLoad(250), false);
});
test('非法距离不加载', () => {
  const l = createLazyLoader({ load: async () => 1, prefetchMargin: 200 });
  assert.equal(l.shouldLoad(NaN), false);
  assert.equal(l.shouldLoad(Infinity), false);
});
test('prefetch 不抛错', async () => {
  const l = createLazyLoader({ load: async () => { throw new Error('x'); } });
  l.prefetch(['a', 'b']);
  await new Promise(r => setTimeout(r, 10));
  assert.equal(l.loaded(), 0);
});
