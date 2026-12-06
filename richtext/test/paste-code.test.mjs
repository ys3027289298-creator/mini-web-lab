import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitize,
  fromPaste,
  sanitizeIncoming,
  externalResources,
  preserveIndent,
  indentProfile,
  safeLink,
} from '../src/richtext.mjs';
import { ALLOWED_TAGS } from '../src/rules.mjs';

// 真实粘贴形状：外层 div 带 class，pre/code 带内联样式并引用外链背景图。
const PASTED = [
  '<div class="copy" style="background:url(https://blocked.example/bg.png)">',
  '<pre style="font:14px Menlo"><code>function f(a) {',
  '  if (a < 0) {',
  '    return -a;',
  '  }',
  '  return a;',
  '}</code></pre>',
  '</div>',
].join('\n');

test('粘贴后样式与类名全部剥掉', () => {
  const out = fromPaste(PASTED);
  assert.ok(!out.includes('style'));
  assert.ok(!out.includes('class='));
  assert.ok(!out.includes('blocked.example'));
});
test('粘贴后保留结构（pre/code 及其内容）', () => {
  const out = fromPaste(PASTED);
  assert.ok(out.includes('<pre>'));
  assert.ok(out.includes('<code>'));
  assert.ok(out.includes('function f(a)'));
});
test('粘贴后的换行与缩进逐字符保留', () => {
  const out = fromPaste(PASTED);
  const p = preserveIndent(PASTED, out);
  assert.equal(p.same, true);
  assert.deepEqual(p.after.prefixes, ['', '  ', '    ', '  ', '  ', '']);
});
test('缩进语义：剥样式不会 trim 或折叠空白', () => {
  const html = '<pre><code>\ta();\n        b();</code></pre>';
  const out = fromPaste(html);
  assert.equal(out, html);
  assert.deepEqual(indentProfile(out).prefixes, ['\t', '        ']);
});
test('内容里的尖括号原样保留，不当标签删除', () => {
  const html = '<pre><code>if (a &lt; b) {}</code></pre>';
  assert.equal(fromPaste(html), html);
});
test('脚本连内容一起删', () => {
  assert.equal(fromPaste('<script>alert(1)</script>ok'), 'ok');
});
test('style 块整段删除（其中的 @import 外链随之消失）', () => {
  const out = fromPaste('<style>@import url(https://blocked.example/x.css);</style><p>x</p>');
  assert.ok(!out.includes('blocked.example'));
  assert.ok(out.includes('<p>x</p>'));
});
test('单引号的 style 属性同样被剥', () => {
  const out = fromPaste("<p style='color:red'>x</p>");
  assert.equal(out, '<p>x</p>');
});
test('事件属性三种写法都被剥', () => {
  assert.equal(fromPaste('<p onclick="x()">a</p>'), '<p>a</p>');
  assert.equal(fromPaste("<p onclick='x()'>a</p>"), '<p>a</p>');
  assert.equal(fromPaste('<p onclick=x()>a</p>'), '<p>a</p>');
});
test('外链资源识别：样式与外链属性里的地址都被找出', () => {
  assert.deepEqual(externalResources(PASTED), ['https://blocked.example/bg.png']);
  assert.deepEqual(
    externalResources('<style>@import url(https://blocked.example/f.css);</style>'),
    ['https://blocked.example/f.css'],
  );
});
test('站内地址不算外链', () => {
  assert.deepEqual(externalResources('<img src="https://mine.example/a.png">', ['mine.example']), []);
});
test('服务端清洗与前端粘贴清洗同一规则', () => {
  assert.equal(sanitizeIncoming(PASTED).html, sanitize(PASTED).html);
});
test('白名单覆盖代码结构所需的标签', () => {
  for (const t of ['pre', 'code', 'br', 'table']) assert.ok(ALLOWED_TAGS.includes(t));
  assert.ok(!ALLOWED_TAGS.includes('div'));
});
test('a 的 javascript 协议 href 被剥', () => {
  assert.equal(sanitize('<a href="javascript:alert(1)">x</a>').html, '<a>x</a>');
});
test('正常 https 链接保留', () => {
  assert.equal(sanitize('<a href="https://a.example/x">x</a>').html, '<a href="https://a.example/x">x</a>');
});
test('相对链接放行', () => {
  assert.equal(safeLink('/a/b').relative, true);
});

test('href 里的换行/空白混淆不能绕过协议校验', () => {
  assert.equal(sanitize('<a href="java\nscript:alert(1)">x</a>').html, '<a>x</a>');
  assert.equal(sanitize('<a href="  JavaScript:alert(1)">x</a>').html, '<a>x</a>');
  assert.equal(safeLink('java\nscript:alert(1)').ok, false);
});
test('白名单外的容器标签去掉、内容保留', () => {
  assert.equal(fromPaste('<span style="color:red">a</span>b'), 'ab');
  assert.equal(fromPaste('<iframe src="https://evil"></iframe>'), '');
});
