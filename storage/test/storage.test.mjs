
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStorage } from '../src/storage.mjs';

function clock() { let t = 0; return { now: () => t, tick: (ms) => { t += ms; } }; }

test('存取', () => {
  const s = createStorage();
  s.set('a', 1);
  assert.equal(s.get('a'), 1);
});
test('不存在返回 undefined', () => {
  assert.equal(createStorage().get('x'), undefined);
});
test('TTL 过期', () => {
  const c = clock();
  const s = createStorage({ now: c.now });
  s.set('a', 1, { ttlMs: 100 });
  c.tick(200);
  assert.equal(s.get('a'), undefined);
});
test('TTL 内有效', () => {
  const c = clock();
  const s = createStorage({ now: c.now });
  s.set('a', 1, { ttlMs: 100 });
  c.tick(50);
  assert.equal(s.get('a'), 1);
});
test('容量满淘汰最旧', () => {
  const c = clock();
  const s = createStorage({ capacity: 2, now: c.now });
  s.set('a', 1); c.tick(10);
  s.set('b', 2); c.tick(10);
  s.set('c', 3);
  assert.equal(s.get('a'), undefined);
  assert.equal(s.get('c'), 3);
});
test('删除', () => {
  const s = createStorage();
  s.set('a', 1);
  assert.equal(s.remove('a'), true);
  assert.equal(s.size(), 0);
});
test('导出导入往返', () => {
  const s = createStorage();
  s.set('a', { x: 1 });
  const json = s.export();
  const t = createStorage();
  t.import(json);
  assert.deepEqual(t.get('a'), { x: 1 });
});
test('getSafe 对缺失返回兜底', () => {
  assert.equal(createStorage().getSafe('nope', 'def'), 'def');
});
test('覆盖写不占额外容量', () => {
  const s = createStorage({ capacity: 2 });
  s.set('a', 1); s.set('a', 2); s.set('b', 3);
  assert.equal(s.size(), 2);
  assert.equal(s.get('a'), 2);
});
