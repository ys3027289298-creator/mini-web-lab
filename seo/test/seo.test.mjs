
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMeta, titleTooLong, canonicalOf, jsonLd } from '../src/seo.mjs';

test('拼 title', () => {
  assert.ok(buildMeta({ title: 'a' }).includes('<title>a</title>'));
});
test('拼 description', () => {
  assert.ok(buildMeta({ description: 'd' }).includes('name="description"'));
});
test('拼 canonical', () => {
  assert.ok(buildMeta({ canonical: 'https://a.com' }).includes('rel="canonical"'));
});
test('noindex', () => {
  assert.ok(buildMeta({ noindex: true }).includes('noindex'));
});
test('转义尖括号', () => {
  assert.ok(!buildMeta({ title: '<script>' }).includes('<script>'));
});

test('短标题不超长', () => {
  assert.equal(titleTooLong('abc').tooLong, false);
});
test('中文按宽字符算', () => {
  const r = titleTooLong('一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十');
  assert.ok(r.px > 300);
});
test('超长标题被标记', () => {
  assert.equal(titleTooLong('a'.repeat(200)).tooLong, true);
});

test('canonical 去参数', () => {
  const r = canonicalOf('https://a.com/x?utm=1&id=2');
  assert.ok(!r.url.includes('utm'));
});
test('保留白名单参数', () => {
  assert.ok(canonicalOf('https://a.com/x?id=2&utm=1', { keep: ['id'] }).url.includes('id=2'));
});
test('去掉 hash', () => {
  assert.ok(!canonicalOf('https://a.com/x#top').url.includes('#'));
});
test('非法 url 返回 null', () => {
  assert.equal(canonicalOf('not a url').url, null);
});

test('JSON-LD 生成', () => {
  const r = jsonLd('Article', { headline: 'a' }, ['headline']);
  assert.equal(r.ok, true);
  assert.ok(r.value.includes('schema.org'));
});
test('缺必填报错', () => {
  assert.deepEqual(jsonLd('Article', {}, ['headline']).missing, ['headline']);
});
