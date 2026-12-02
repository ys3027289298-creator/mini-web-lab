
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createI18n } from '../src/i18n.mjs';

const i18n = createI18n({
  dict: { zh: { hi: '你好 {name}', only: '仅中文' }, en: { hi: 'Hi {name}' } },
});

test('当前语言命中', () => {
  assert.equal(i18n.t('zh', 'hi', { name: '张三' }), '你好 张三');
});
test('缺失变量保留占位', () => {
  assert.equal(i18n.t('zh', 'hi', {}), '你好 {name}');
});
test('回退到默认语言', () => {
  assert.equal(i18n.t('ja', 'hi', { name: 'X' }), 'Hi X');
});
test('完全缺失返回键名并记录', () => {
  assert.equal(i18n.t('zh', 'nope'), 'nope');
  assert.deepEqual(i18n.missing(), [{ lang: 'zh', key: 'nope' }]);
});
test('中文无复数变化', () => {
  assert.equal(i18n.plural('zh', 5, { one: '个', other: '个' }), '个');
});
test('英文单数', () => {
  assert.equal(i18n.plural('en', 1, { one: 'item', other: 'items' }), 'item');
});
test('英文复数', () => {
  assert.equal(i18n.plural('en', 2, { one: 'item', other: 'items' }), 'items');
});
test('俄语 1 用 one', () => {
  assert.equal(i18n.plural('ru', 1, { one: 'a', few: 'b', many: 'c' }), 'a');
});
test('俄语 3 用 few', () => {
  assert.equal(i18n.plural('ru', 3, { one: 'a', few: 'b', many: 'c' }), 'b');
});
test('俄语 11 用 many', () => {
  assert.equal(i18n.plural('ru', 11, { one: 'a', few: 'b', many: 'c' }), 'c');
});
test('has 判断', () => {
  assert.equal(i18n.has('zh', 'only'), true);
  assert.equal(i18n.has('en', 'only'), false);
});
