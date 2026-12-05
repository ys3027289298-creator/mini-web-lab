
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tokenize, escapeHtml, render, showLineNumbers } from '../src/highlight.mjs';

test('识别关键字', () => {
  const t = tokenize('const a', { keywords: ['const'] });
  assert.equal(t[0].type, 'keyword');
});
test('普通标识符', () => {
  const t = tokenize('foo', { keywords: ['const'] });
  assert.equal(t[0].type, 'plain');
});
test('识别字符串', () => {
  const t = tokenize('"abc"');
  assert.equal(t[0].type, 'string');
});
test('字符串里的转义引号不结束', () => {
  const t = tokenize('"a\\"b"');
  assert.equal(t[0].text, '"a\\"b"');
});
test('识别注释', () => {
  const t = tokenize('// hi\nx');
  assert.equal(t[0].type, 'comment');
});
test('注释到行尾结束', () => {
  const t = tokenize('// hi\nx');
  assert.equal(t[0].text, '// hi');
});
test('转义尖括号', () => {
  assert.equal(escapeHtml('<a>'), '&lt;a&gt;');
});
test('转义与号', () => {
  assert.equal(escapeHtml('a&b'), 'a&amp;b');
});
test('渲染带类名', () => {
  const r = render([{ type: 'keyword', text: 'const' }]);
  assert.ok(r.includes('tok-keyword'));
});
test('渲染前转义', () => {
  const r = render([{ type: 'plain', text: '<b>' }]);
  assert.ok(r.includes('&lt;b&gt;'));
});
test('少行显示行号', () => {
  assert.equal(showLineNumbers(10), true);
});
test('多行不显示行号', () => {
  assert.equal(showLineNumbers(500), false);
});
