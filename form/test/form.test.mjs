
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createForm } from '../src/form.mjs';

const req = (v) => (v ? null : '必填');
const min3 = (v) => (String(v ?? '').length >= 3 ? null : '至少 3 个字符');

test('初始值', () => {
  const f = createForm({ name: '' });
  assert.equal(f.values.name, '');
});
test('blur 后校验', () => {
  const f = createForm({ name: '' }, { name: req });
  f.onBlur('name');
  assert.equal(f.errors.name, '必填');
});
test('输入时未触摸不校验', () => {
  const f = createForm({ name: '' }, { name: min3 });
  f.onChange('name', 'a');
  assert.equal(f.errors.name, undefined);
});
test('触摸后输入触发重校验', () => {
  const f = createForm({ name: '' }, { name: min3 });
  f.onBlur('name');
  f.onChange('name', 'abcd');
  assert.equal(f.errors.name, undefined);
});
test('validate 全部字段', () => {
  const f = createForm({ a: '', b: '' }, { a: req, b: req });
  assert.equal(f.validate(), false);
  assert.ok(f.errors.a && f.errors.b);
});
test('dirty 只列改动字段', () => {
  const f = createForm({ a: 1, b: 2 });
  f.onChange('b', 3);
  assert.deepEqual(f.dirty(), ['b']);
});
test('有错误时禁用提交', () => {
  const f = createForm({ a: '' }, { a: req });
  f.validate();
  assert.equal(f.isDisabled(), true);
});
test('提交成功', async () => {
  const f = createForm({ a: 'ok' }, { a: req });
  const r = await f.submit(async (v) => v.a);
  assert.equal(r.ok, true);
  assert.equal(r.value, 'ok');
});
test('校验失败不提交', async () => {
  let called = 0;
  const f = createForm({ a: '' }, { a: req });
  const r = await f.submit(async () => { called++; });
  assert.equal(r.ok, false);
  assert.equal(called, 0);
});
test('提交中重复提交被挡', async () => {
  const f = createForm({ a: 'x' }, {});
  let resolve;
  const p = f.submit(() => new Promise((r) => { resolve = r; }));
  const r2 = await f.submit(async () => 'again');
  assert.equal(r2.ok, false);
  assert.equal(r2.reason, 'already');
  resolve('done');
  await p;
});
test('提交异常返回 error', async () => {
  const f = createForm({ a: 'x' }, {});
  const r = await f.submit(async () => { throw new Error('boom'); });
  assert.equal(r.ok, false);
  assert.equal(r.error.message, 'boom');
});
