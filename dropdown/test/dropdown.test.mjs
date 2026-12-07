
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toggle, filter, group, summarize } from '../src/dropdown.mjs';

test('点击切换展开', () => {
  assert.equal(toggle({ open: false }).open, true);
});
test('强制收起', () => {
  assert.equal(toggle({ open: true }, { force: false }).open, false);
});
test('收起时清空查询', () => {
  assert.equal(toggle({ open: true, query: 'ab' }, { force: false }).query, '');
});
test('空查询返回全部', () => {
  assert.equal(filter([{ label: 'a' }], '').length, 1);
});
test('按标签过滤', () => {
  assert.equal(filter([{ label: 'apple' }, { label: 'pear' }], 'app').length, 1);
});
test('按值过滤', () => {
  assert.equal(filter([{ label: 'x', value: 'apple' }], 'app').length, 1);
});
test('大小写不敏感', () => {
  assert.equal(filter([{ label: 'Apple' }], 'APP').length, 1);
});
test('分组按数量不为零', () => {
  const r = group([{ g: 'a' }, { g: 'a' }], (x) => x.g);
  assert.equal(r.length, 1);
});
test('多组依次返回', () => {
  const r = group([{ g: 'a' }, { g: 'b' }], (x) => x.g);
  assert.equal(r.length, 2);
});
test('未选时无文本', () => {
  assert.equal(summarize([]).count, 0);
});
test('少量选中直接列出', () => {
  assert.equal(summarize(['a', 'b']).text, 'a、b');
});
test('超出时显示等N项', () => {
  assert.ok(summarize(['a', 'b', 'c', 'd']).text.includes('4 项'));
});
