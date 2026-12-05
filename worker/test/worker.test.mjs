
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkerPool, transfer, classify } from '../src/worker.mjs';

test('单任务执行', async () => {
  const p = createWorkerPool({ size: 1 });
  assert.equal(await p.run(async () => 42), 42);
});
test('并发不超过池大小', async () => {
  const p = createWorkerPool({ size: 2 });
  let peak = 0;
  const mk = () => async () => { peak = Math.max(peak, p.busy); await new Promise((r) => setTimeout(r, 10)); return 1; };
  await Promise.all([p.run(mk()), p.run(mk()), p.run(mk())]);
  assert.ok(peak <= 2);
});
test('任务失败传播', async () => {
  const p = createWorkerPool({ size: 1 });
  await assert.rejects(() => p.run(async () => { throw new Error('boom'); }), /boom/);
});
test('失败后仍可继续', async () => {
  const p = createWorkerPool({ size: 1 });
  await assert.rejects(() => p.run(async () => { throw new Error('x'); }));
  assert.equal(await p.run(async () => 'ok'), 'ok');
});
test('结果可查', async () => {
  const p = createWorkerPool({ size: 1 });
  await p.run(async () => 1);
  assert.equal(p.resultOf(1).ok, true);
});

test('transfer 返回副本', () => {
  const b = new ArrayBuffer(8);
  const r = transfer(b);
  assert.equal(r.ok, true);
  assert.equal(r.buffer.byteLength, 8);
});
test('transfer 非 buffer 被拒', () => {
  assert.equal(transfer({}).reason, 'not_buffer');
});

test('分类 error', () => {
  assert.equal(classify({ type: 'error', message: 'x' }).kind, 'error');
});
test('分类 progress', () => {
  assert.equal(classify({ type: 'progress', value: 0.5 }).kind, 'progress');
});
test('分类 data', () => {
  assert.equal(classify({ a: 1 }).kind, 'data');
});
