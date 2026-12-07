
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { steps, canNext, back, saveStep } from '../src/wizard.mjs';

test('按每步数量切分', () => {
  assert.equal(steps([1, 2, 3, 4], 2).length, 2);
});
test('最后一步不足', () => {
  assert.equal(steps([1, 2, 3], 2).pop().length, 1);
});
test('必填都填可前进', () => {
  assert.equal(canNext({ a: 1 }, [{ name: 'a', required: true }]).ok, true);
});
test('缺必填不能前进', () => {
  assert.deepEqual(canNext({}, [{ name: 'a', required: true }]).missing, ['a']);
});
test('非必填不拦', () => {
  assert.equal(canNext({}, [{ name: 'a' }]).ok, true);
});
test('空串算未填', () => {
  assert.equal(canNext({ a: '' }, [{ name: 'a', required: true }]).ok, false);
});
test('回退不清空', () => {
  assert.equal(back({ a: 1 }).cleared, false);
});
test('保存按步存', () => {
  assert.equal(saveStep({}, 1, { a: 1 })[1].a, 1);
});
