
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickStrategy, cacheName, staleCaches, shouldPrompt, fallback } from '../src/pwa.mjs';

test('POST 不走缓存', () => {
  assert.equal(pickStrategy({ method: 'POST', type: 'xhr', url: '/a' }), 'network-only');
});
test('导航请求网络优先', () => {
  assert.equal(pickStrategy({ method: 'GET', type: 'navigate', url: '/a' }), 'network-first');
});
test('静态资源缓存优先', () => {
  assert.equal(pickStrategy({ method: 'GET', type: 'xhr', url: '/assets/a.js' }), 'cache-first');
});
test('接口网络优先', () => {
  assert.equal(pickStrategy({ method: 'GET', type: 'xhr', url: '/api/x' }), 'network-first');
});
test('其他走 SWR', () => {
  assert.equal(pickStrategy({ method: 'GET', type: 'xhr', url: '/other' }), 'stale-while-revalidate');
});

test('缓存名带版本', () => {
  assert.equal(cacheName('app', 3), 'app-v3');
});
test('旧版本缓存被列出', () => {
  const r = staleCaches(['app-v1', 'app-v2', 'app-v3', 'other-v1'], { prefix: 'app', version: 3 });
  assert.deepEqual(r, ['app-v1', 'app-v2']);
});
test('当前版本不在旧列表', () => {
  assert.ok(!staleCaches(['app-v3'], { prefix: 'app', version: 3 }).includes('app-v3'));
});

test('有更新且活跃才提示', () => {
  assert.equal(shouldPrompt({ hasUpdate: true, userActive: true, now: 0 }), true);
});
test('没更新不提示', () => {
  assert.equal(shouldPrompt({ hasUpdate: false, userActive: true, now: 0 }), false);
});
test('用户不活跃不提示', () => {
  assert.equal(shouldPrompt({ hasUpdate: true, userActive: false, now: 0 }), false);
});
test('间隔内不重复提示', () => {
  assert.equal(shouldPrompt({ hasUpdate: true, userActive: true, lastPromptAt: 0, now: 1000 }), false);
});
test('超过间隔可再提示', () => {
  assert.equal(shouldPrompt({ hasUpdate: true, userActive: true, lastPromptAt: 0, now: 4000000 }), true);
});

test('缓存命中用缓存', () => {
  assert.equal(fallback('cached', 'offline').source, 'cache');
});
test('无缓存用兜底页', () => {
  assert.equal(fallback(null, 'offline').source, 'offline');
});
test('都没有返回 none', () => {
  assert.equal(fallback(null, null).source, 'none');
});
