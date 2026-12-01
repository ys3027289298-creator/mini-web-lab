
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLazyLoader, routeKey } from '../src/lazy.mjs';
import { createRouter } from '../../router/src/router.mjs';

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

// --- 快速切页：后返回的不得覆盖先返回的 ---

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

// 每次 load 返回一个可控 promise
function makeArena() {
  const gates = new Map();
  const load = (key) => {
    const d = deferred();
    gates.set(key, d);
    return d.promise;
  };
  return { gates, load };
}

test('A 未完成切到 B：B 先渲染，A 完成后被丢弃', async () => {
  let route = '/a';
  const arena = makeArena();
  const l = createLazyLoader({ load: arena.load });
  const rendered = [];
  const getKey = () => routeKey({ path: route });

  const a = l.loadGuarded('a', { getKey, onCommit: (v) => rendered.push(v) });
  route = '/b';
  const b = l.loadGuarded('b', { getKey, onCommit: (v) => rendered.push(v) });
  route = '/b';

  arena.gates.get('b').resolve('B');
  assert.deepEqual(await b, { committed: true, stale: false, value: 'B' });
  arena.gates.get('a').resolve('A');
  assert.equal((await a).stale, true);

  assert.deepEqual(rendered, ['B'], '先返回的页面保留，后完成的 A 未覆盖');
  assert.equal(l.stats().discarded, 1);
});
test('仍在本页：回调正常提交', async () => {
  const arena = makeArena();
  const l = createLazyLoader({ load: arena.load });
  const rendered = [];
  const p = l.loadGuarded('a', { getKey: () => routeKey({ path: '/a' }), onCommit: (v) => rendered.push(v) });
  arena.gates.get('a').resolve('A');
  assert.deepEqual(await p, { committed: true, stale: false, value: 'A' });
  assert.deepEqual(rendered, ['A']);
});
test('切走又切回同一页：判据通过，不误丢', async () => {
  let route = '/a';
  const arena = makeArena();
  const l = createLazyLoader({ load: arena.load });
  const rendered = [];
  const p = l.loadGuarded('a', { getKey: () => routeKey({ path: route }), onCommit: (v) => rendered.push(v) });
  route = '/b';
  route = '/a';
  arena.gates.get('a').resolve('A');
  assert.deepEqual(await p, { committed: true, stale: false, value: 'A' });
  assert.deepEqual(rendered, ['A']);
});
test('同一串切换重放两次得到同样的最终页面', async () => {
  async function scenario() {
    let route = '/a';
    const rendered = [];
    const arena = makeArena();
    const l = createLazyLoader({ load: arena.load });
    const getKey = () => routeKey({ path: route });

    const a = l.loadGuarded('a', { getKey, onCommit: (v) => rendered.push(v) });
    route = '/b';
    const b = l.loadGuarded('b', { getKey, onCommit: (v) => rendered.push(v) });

    arena.gates.get('b').resolve('B');
    await b;
    arena.gates.get('a').resolve('A');
    await a;
    return { rendered, stats: l.stats() };
  }
  const first = await scenario();
  assert.deepEqual(first.rendered, ['B']);
  assert.deepEqual(first, await scenario());
});
test('过期回调不渲染，但结果进缓存，切回直接命中', async () => {
  let route = '/a';
  const arena = makeArena();
  const l = createLazyLoader({ load: arena.load });
  const p = l.loadGuarded('a', { getKey: () => routeKey({ path: route }) });
  route = '/b';
  arena.gates.get('a').resolve('A');
  assert.equal((await p).stale, true);
  assert.equal(l.loaded(), 1, '结果已缓存');
});
test('回调表条目数等于同时在途模块数', async () => {
  const arena = makeArena();
  const l = createLazyLoader({ load: arena.load });
  const p1 = l.loadGuarded('a', { getKey: () => '/a' });
  const p2 = l.loadGuarded('b', { getKey: () => '/b' });
  assert.equal(l.inFlightCount(), 2);
  arena.gates.get('a').resolve('A');
  await p1;
  assert.equal(l.inFlightCount(), 1);
  arena.gates.get('b').resolve('B');
  await p2;
  assert.equal(l.inFlightCount(), 0);
  assert.equal(l.stats().peakInFlight, 2);
});
test('在途回调表上界可配，超出抛错', async () => {
  const arena = makeArena();
  const l = createLazyLoader({ load: arena.load, maxGuards: 1 });
  const p1 = l.loadGuarded('a', { getKey: () => '/a' });
  await assert.rejects(() => l.loadGuarded('b', { getKey: () => '/b' }), RangeError);
  arena.gates.get('a').resolve('A');
  await p1;
  assert.equal(l.inFlightCount(), 0);
});

// --- routeKey 生成规则 ---

test('routeKey 是字符串且只取决于内容', () => {
  const s = { path: '/users/:id', params: { id: '7' } };
  const clone = JSON.parse(JSON.stringify(s));
  assert.equal(typeof routeKey(s), 'string');
  assert.equal(routeKey(s), routeKey(clone));
  assert.equal(routeKey(null), '');
});
test('参数顺序不同但语义相同：相等', () => {
  assert.equal(
    routeKey({ path: '/x', params: { a: '1', b: '2' } }),
    routeKey({ path: '/x', params: { b: '2', a: '1' } }),
  );
});
test('尾部斜杠归一', () => {
  assert.equal(routeKey({ path: '/a/' }), routeKey({ path: '/a' }));
  assert.equal(routeKey({ path: '/' }), '/');
});
test('不混入时间戳：同一页面每次导航都相等', () => {
  assert.equal(routeKey({ path: '/a', at: Date.now() }), routeKey({ path: '/a', at: Date.now() }));
});
test('不同路径或参数：不相等，判据不会恒通过', () => {
  assert.notEqual(routeKey({ path: '/a' }), routeKey({ path: '/b' }));
  assert.notEqual(routeKey({ path: '/x', params: { q: '1' } }), routeKey({ path: '/x', params: { q: '2' } }));
});

// --- 与真实 router 组合 ---

test('接 router.current：切页后旧回调丢弃、新页渲染', async () => {
  const router = createRouter({
    routes: [{ path: '/a', name: 'a' }, { path: '/b', name: 'b' }],
  });
  await router.go('#/a');
  const arena = makeArena();
  const l = createLazyLoader({ load: arena.load });
  const rendered = [];
  const getKey = () => routeKey(router.current);
  const commit = (v, module) => rendered.push(`${module}:${v}`);

  const a = l.loadGuarded('a', { getKey, onCommit: commit });
  await router.go('#/b');
  const b = l.loadGuarded('b', { getKey, onCommit: commit });

  arena.gates.get('b').resolve('B');
  await b;
  arena.gates.get('a').resolve('A');
  assert.equal((await a).stale, true);
  assert.deepEqual(rendered, ['b:B']);
});
