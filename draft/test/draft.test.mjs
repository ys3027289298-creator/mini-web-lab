
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeWindow, flushCount, createDraft } from '../src/draft.mjs';

function clock() { let t = 0; return { now: () => t, tick: (ms) => { t += ms; } }; }
function memory() {
  const m = new Map();
  return { set: (k, v) => m.set(k, v), get: (k) => m.get(k) };
}

test('窗口取九十分位', () => {
  assert.equal(mergeWindow([10, 20, 30, 40, 50, 60, 70, 80, 90, 100]), 90);
});
test('窗口不随样本多少固定', () => {
  assert.equal(mergeWindow([5, 15]), 15);
});
test('空分布窗口为零', () => {
  assert.equal(mergeWindow([]), 0);
});
test('写入次数由停顿与窗口定出', () => {
  assert.equal(flushCount([10, 100, 20, 300], 50), 3);
});
test('所有停顿都在窗口内只写一次', () => {
  assert.equal(flushCount([10, 20], 50), 1);
});
test('停顿到窗口后合并落盘', () => {
  const c = clock();
  const backend = memory();
  const d = createDraft({ backend, now: c.now, mergeMs: 100 });
  d.input('a', 1);
  assert.equal(d.due(), false);
  c.tick(120);
  assert.equal(d.due(), true);
  assert.equal(d.flush().written, true);
});
test('合并前写入不落盘', () => {
  const backend = memory();
  const d = createDraft({ backend, mergeMs: 100 });
  d.input('a', 1);
  assert.equal(d.flush().written, false);
});
test('强制落盘绕过合并窗口', () => {
  const backend = memory();
  const d = createDraft({ backend, mergeMs: 100 });
  d.input('a', 1);
  assert.equal(d.flush({ force: true }).written, true);
  assert.equal(backend.get('draft').values.a, 1);
});
test('没有持久层则不落盘', () => {
  const d = createDraft();
  d.input('a', 1);
  assert.equal(d.flush().reason, 'no_backend');
});
test('刷新后可恢复草稿', () => {
  const backend = memory();
  const a = createDraft({ backend, mergeMs: 0 });
  a.input('name', '张三');
  a.flush();
  const b = createDraft({ backend });
  assert.equal(b.restore().values.name, '张三');
});
test('无草稿恢复为空', () => {
  assert.equal(createDraft({ backend: memory() }).restore(), null);
});
test('落盘后不再重复写', () => {
  const d = createDraft({ backend: memory(), mergeMs: 0 });
  d.input('a', 1);
  d.flush();
  assert.equal(d.flush().written, false);
});
