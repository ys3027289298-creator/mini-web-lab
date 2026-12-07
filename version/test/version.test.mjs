
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { submit, explain, strategy } from '../src/version.mjs';

test('版本一致时提交成功', () => {
  const r = submit({ id: 'a', version: 1, step: 2 }, { version: 1 });
  assert.equal(r.ok, true);
});
test('提交成功后版本加一', () => {
  assert.equal(submit({ id: 'a', version: 1 }, { version: 1 }).record.version, 2);
});
test('版本不一致被拒', () => {
  const r = submit({ id: 'a', version: 3 }, { version: 2 });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'conflict');
});
test('拒绝时不产生记录', () => {
  assert.equal(submit({ id: 'a', version: 3 }, { version: 1 }).record, undefined);
});
test('拒绝时带回当前那份', () => {
  const r = submit({ id: 'a', version: 3, step: 2, at: 't1' }, { version: 1 });
  assert.deepEqual(r.current, { id: 'a', version: 3, step: 2, at: 't1' });
});
test('说明里指明去看哪一份', () => {
  const r = explain({ id: 'a', step: 2, at: 't1' });
  assert.equal(r.lookAt.id, 'a');
  assert.equal(r.lookAt.step, 2);
});
test('单标签页用版本号', () => {
  assert.equal(strategy({ tabs: 1 }).mode, 'version');
});
test('多标签页退回加锁', () => {
  assert.equal(strategy({ tabs: 2 }).mode, 'lock');
});
test('多标签页理由是并发假设失效', () => {
  assert.equal(strategy({ tabs: 3 }).reason, 'multi_tab');
});
