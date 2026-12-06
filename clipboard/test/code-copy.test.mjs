import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  plainCopy,
  codePayload,
  stripLineNumbers,
  truncateLines,
} from '../src/clipboard.mjs';

test('纯文本复制来源是原始代码，不是渲染结果', () => {
  const code = 'const s = "<b>";';
  const rendered = '<span class="tok-keyword">const</span><span class="tok-plain"> </span>' +
    '<span class="tok-string">&quot;&lt;b&gt;&quot;</span><span class="tok-plain">;</span>';
  assert.equal(plainCopy(code), code);
  assert.equal(plainCopy(rendered), rendered); // 由调用方保证传的是源码
  assert.ok(!plainCopy(code).includes('tok-'));
});
test('代码块载荷只有 text/plain，不带 text/html', () => {
  const p = codePayload('a < b');
  assert.deepEqual(Object.keys(p), ['text/plain']);
  assert.equal(p['text/plain'], 'a < b');
});
test('空代码不产生载荷', () => {
  assert.equal(codePayload(''), null);
});
test('行号按行剥离，不按字符串截断', () => {
  assert.equal(stripLineNumbers('1\ta\n2\tb'), 'a\nb');
  assert.equal(stripLineNumbers('1: a\n2: b'), 'a\nb');
  assert.equal(stripLineNumbers('1. a\n2. b'), 'a\nb');
});
test('剥离行号后缩进保持', () => {
  const numbered = '1\t  x\n2\t    y';
  assert.equal(plainCopy(numbered, { lineNumbers: true }), '  x\n    y');
  assert.equal(stripLineNumbers('1、  z'), '  z');
});
test('正文行首数字后没有分隔符不算行号', () => {
  assert.equal(stripLineNumbers('123abc'), '123abc');
  assert.equal(stripLineNumbers(' 42'), ' 42');
});
test('按行截断保留整行，不切断缩进', () => {
  assert.equal(truncateLines('  a\n  b\n  c', 2), '  a\n  b');
});
