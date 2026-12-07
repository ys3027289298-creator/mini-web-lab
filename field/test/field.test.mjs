
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validate, shouldShowError, aria, counter } from '../src/field.mjs';

test('必填为空报错', () => {
  assert.equal(validate({ required: true }, '').ok, false);
});
test('必填有值通过', () => {
  assert.equal(validate({ required: true }, 'x').ok, true);
});
test('超长报错', () => {
  assert.equal(validate({ maxLength: 3 }, 'abcd').ok, false);
});
test('长度内通过', () => {
  assert.equal(validate({ maxLength: 3 }, 'ab').ok, true);
});
test('正则不匹配报错', () => {
  assert.equal(validate({ pattern: '^\\d+$' }, 'abc').ok, false);
});
test('正则匹配通过', () => {
  assert.equal(validate({ pattern: '^\\d+$' }, '123').ok, true);
});
test('非必填空值不报错', () => {
  assert.equal(validate({}, '').ok, true);
});
test('未失焦不显示错误', () => {
  assert.equal(shouldShowError(false, { code: 'x' }).show, false);
});
test('失焦且报错才显示', () => {
  assert.equal(shouldShowError(true, { code: 'x' }).show, true);
});
test('有错误时标记无效', () => {
  assert.equal(aria({ id: 'a' }, { code: 'x' })['aria-invalid'], 'true');
});
test('错误时关联错误说明', () => {
  assert.equal(aria({ id: 'a' }, { code: 'x' })['aria-describedby'], 'a-error');
});
test('无错误时关联提示', () => {
  assert.equal(aria({ id: 'a', hint: 'h' }, null)['aria-describedby'], 'a-hint');
});
test('接近上限才显示计数', () => {
  assert.equal(counter('abcdefg', 10).show, false);
});
test('达到阈值显示计数', () => {
  assert.equal(counter('abcdefgh', 10).show, true);
});
test('剩余字数不为负', () => {
  assert.equal(counter('abcdefghijkl', 10).left, 0);
});
