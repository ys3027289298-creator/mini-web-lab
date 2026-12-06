import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  withLineNumbers,
  stripLineNumbers,
  copyText,
  copyFromRendered,
  collapseByViewport,
  renderCode,
} from '../src/highlight.mjs';

test('加行号：每行前缀 序号 + 制表符', () => {
  assert.equal(withLineNumbers('a\nb'), '1\ta\n2\tb');
});
test('按行剥离行号，缩进逐字符保留', () => {
  const code = 'if (x) {\n\t  y();\n}';
  const numbered = withLineNumbers(code);
  assert.equal(stripLineNumbers(numbered), code);
});
test('正文里的数字不被当成行号（只认行首）', () => {
  const numbered = '1\tconst n = 10';
  assert.equal(stripLineNumbers(numbered), 'const n = 10');
});
test('纯文本复制不经过渲染，不带高亮标签', () => {
  const code = 'const s = "<b>";';
  const { html } = renderCode(code);
  assert.ok(html.includes('tok-'));
  const plain = copyText(code);
  assert.equal(plain, code);
  assert.ok(!plain.includes('tok-'));
  assert.ok(!plain.includes('<span'));
});
test('带行号时复制结果为原始代码', () => {
  const code = '  a\n    b';
  assert.equal(copyText(withLineNumbers(code), { lineNumbers: true }), code);
});
test('从渲染结果兜底还原：仅在没有原始代码时使用', () => {
  const code = 'a < b';
  const { html } = renderCode(code);
  assert.equal(copyFromRendered(html), code);
  assert.equal(copyFromRendered(html, { lineNumbers: true }), code);
});

test('折叠阈值由屏幕高度定出：默认两屏', () => {
  const code = Array.from({ length: 200 }, (_, i) => `line ${i + 1}`).join('\n');
  const r = collapseByViewport(code, { viewportHeight: 800, lineHeight: 20, screens: 2 });
  assert.equal(r.visibleLines, 80); // floor(800/20) * 2
  assert.equal(r.collapsible, true);
  assert.equal(r.collapsed, true);
  assert.equal(r.shown, 80);
  assert.equal(r.hidden, 120);
});
test('屏幕更高时阈值跟着变大', () => {
  const code = Array.from({ length: 200 }, (_, i) => `l${i}`).join('\n');
  const lap = collapseByViewport(code, { viewportHeight: 800, lineHeight: 20 });
  const tall = collapseByViewport(code, { viewportHeight: 1600, lineHeight: 20 });
  assert.equal(tall.visibleLines, 160);
  assert.ok(tall.hidden < lap.hidden);
});
test('未超过两屏不折叠，全文可见', () => {
  const code = Array.from({ length: 50 }, (_, i) => `l${i}`).join('\n');
  const r = collapseByViewport(code, { viewportHeight: 800, lineHeight: 20 });
  assert.equal(r.collapsible, false);
  assert.equal(r.collapsed, false);
  assert.equal(r.text, code);
});
test('展开后全文可见', () => {
  const code = Array.from({ length: 200 }, (_, i) => `l${i}`).join('\n');
  const r = collapseByViewport(code, { viewportHeight: 800, lineHeight: 20, expanded: true });
  assert.equal(r.collapsed, false);
  assert.equal(r.text, code);
});
test('折叠后的片段按整行切分，不破坏缩进', () => {
  const code = ['function f() {', '  return 1;', '}'].join('\n') + '\n' + Array.from({ length: 100 }, () => '  x();').join('\n');
  const r = collapseByViewport(code, { viewportHeight: 40, lineHeight: 20, screens: 1 });
  assert.equal(r.shown, 2);
  assert.deepEqual(r.text.split('\n'), ['function f() {', '  return 1;']);
  assert.ok(r.omittedText.startsWith('}\n'));
});
