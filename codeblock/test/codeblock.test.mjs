import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  renderServer,
  renderClient,
  renderStable,
  paste,
  copy,
  fold,
  SERVER_RENDER,
  CLIENT_RENDER,
} from '../src/codeblock.mjs';

const WHITE_SCREEN = 'const s = "</script><div>";\nif (a < b) { x(); }';
const PASTED = [
  '<div class="copy" style="background:url(https://blocked.example/bg.png)">',
  '<pre style="font:14px Menlo"><code>function f(a) {',
  '  if (a < 0) {',
  '    return -a;',
  '  }',
  '}</code></pre>',
  '</div>',
].join('\n');

test('白屏场景：结束标签被转义，正文容器不会被提前闭合', () => {
  const r = renderServer(WHITE_SCREEN);
  assert.equal(r.invariant.ok, true);
  assert.equal(r.audit.clean, true);
  assert.ok(!r.html.includes('</script>'));
  assert.ok(!r.html.includes('<div>'));
});
test('转义不变量：输出转义尖括号数 = 输入尖括号数，误差为 0', () => {
  const r = renderServer(WHITE_SCREEN);
  assert.equal(r.invariant.inputAngles, r.invariant.outputAngles);
  assert.equal(r.invariant.relativeError, 0);
});
test('两端共用同一函数引用', () => {
  assert.equal(SERVER_RENDER, CLIENT_RENDER);
  assert.equal(typeof SERVER_RENDER, 'function');
});
test('同一段代码服务端与客户端渲染输出相同', () => {
  const c = renderClient(WHITE_SCREEN);
  assert.equal(c.identical, true);
  assert.equal(c.html, c.serverHtml);
});
test('同一段代码渲染两次逐字节相同', () => {
  assert.equal(renderStable(WHITE_SCREEN).identical, true);
});
test('粘贴：外链资源随样式剥掉，结构保留', () => {
  const p = paste(PASTED);
  assert.ok(!p.html.includes('blocked.example'));
  assert.ok(!p.html.includes('style'));
  assert.ok(p.html.includes('<pre>') && p.html.includes('<code>'));
});
test('粘贴：换行与缩进逐字符保留', () => {
  const p = paste(PASTED);
  assert.equal(p.indent.same, true);
  assert.equal(p.indent.textIdentical, true);
});
test('复制：只给纯文本，且不含高亮标签', () => {
  const p = copy(WHITE_SCREEN);
  assert.deepEqual(Object.keys(p), ['text/plain']);
  assert.equal(p['text/plain'], WHITE_SCREEN);
  assert.ok(!p['text/plain'].includes('tok-'));
});
test('复制：带行号时按行剥离，缩进保留', () => {
  const numbered = '1\t  a\n2\t    b';
  assert.equal(copy(numbered, { lineNumbers: true })['text/plain'], '  a\n    b');
});
test('折叠：超过两屏的部分默认收起', () => {
  const code = Array.from({ length: 300 }, (_, i) => `line ${i}`).join('\n');
  const r = fold(code, { viewportHeight: 800, lineHeight: 20 });
  assert.equal(r.visibleLines, 80);
  assert.equal(r.collapsed, true);
  assert.equal(r.hidden, 220);
});
test('折叠：屏幕高度改变阈值随之改变', () => {
  const code = Array.from({ length: 300 }, (_, i) => `line ${i}`).join('\n');
  assert.equal(fold(code, { viewportHeight: 1200, lineHeight: 20 }).visibleLines, 120);
  assert.equal(fold(code, { viewportHeight: 800, lineHeight: 20, screens: 3 }).visibleLines, 120);
});
test('折叠：不超过两屏不收起，且整行切分', () => {
  const code = 'a\nb\nc';
  assert.equal(fold(code, { viewportHeight: 800, lineHeight: 20 }).collapsed, false);
  const long = Array.from({ length: 100 }, (_, i) => `l${i}`).join('\n');
  const r = fold(long, { viewportHeight: 40, lineHeight: 20, screens: 1 });
  assert.equal(r.shown, 2);
  assert.deepEqual(r.text.split('\n'), ['l0', 'l1']);
});
