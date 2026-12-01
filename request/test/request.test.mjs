
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '../src/request.mjs';

test('正常返回', async () => {
  const c = createClient({ fetchImpl: null });
  const r = await c.request('a', async () => 1);
  assert.equal(r, 1);
});
test('相同 key 去重', async () => {
  const c = createClient();
  let calls = 0;
  const p1 = c.request('k', async () => { calls++; return 1; });
  const p2 = c.request('k', async () => { calls++; return 2; });
  assert.equal(await p1, 1);
  assert.equal(await p2, 1);
  assert.equal(calls, 1);
});
test('不同 key 独立', async () => {
  const c = createClient();
  const [a, b] = await Promise.all([c.request('a', async () => 1), c.request('b', async () => 2)]);
  assert.deepEqual([a, b], [1, 2]);
});
test('完成后可重新请求', async () => {
  const c = createClient();
  await c.request('k', async () => 1);
  assert.equal(await c.request('k', async () => 9), 9);
});
test('重试成功', async () => {
  const c = createClient({ retries: 2 });
  let n = 0;
  const r = await c.request('k', async () => { if (++n < 2) throw new Error('flaky'); return 'ok'; });
  assert.equal(r, 'ok');
  assert.equal(n, 2);
});
test('重试用尽抛出', async () => {
  const c = createClient({ retries: 1 });
  await assert.rejects(() => c.request('k', async () => { throw new Error('bad'); }));
});
test('超时触发中止', async () => {
  const c = createClient({ timeoutMs: 20 });
  await assert.rejects(() => c.request('k', ({ signal }) => new Promise((_, rej) => {
    signal.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; rej(e); });
  })));
});
test('并发上限生效', async () => {
  const c = createClient({ concurrency: 1 });
  let peak = 0, now = 0;
  const mk = (id) => async () => { now++; peak = Math.max(peak, now); await new Promise(r => setTimeout(r, 10)); now--; return id; };
  await Promise.all([c.request('a', mk(1)), c.request('b', mk(2))]);
  assert.equal(peak, 1);
});
