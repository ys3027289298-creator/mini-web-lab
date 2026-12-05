
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitize,
  fromPaste,
  sanitizeIncoming,
  externalImages,
  rehostImages,
  resolveImage,
  safeLink,
  toText,
} from '../src/richtext.mjs';
import { ALLOWED_TAGS, TAG_ATTRS } from '../src/rules.mjs';

test('白名单内的标签保留', () => {
  assert.ok(sanitize('<p>x</p>').html.includes('<p>'));
});
test('白名单外的被去掉', () => {
  assert.equal(sanitize('<script>x</script>').html, 'x');
});
test('记录被去掉的标签', () => {
  assert.deepEqual(sanitize('<div>x</div>').removed, ['div']);
});
test('样式属性一律去掉', () => {
  const { html } = sanitize('<p style="font-size:30px" class="x" id="y">t</p>');
  assert.equal(html, '<p>t</p>');
});
test('内容必需的属性保留', () => {
  const { html } = sanitize('<a href="https://a.com" style="color:red">x</a>');
  assert.equal(html, '<a href="https://a.com">x</a>');
});
test('a 标签的 javascript href 被剥掉', () => {
  const { html } = sanitize('<a href="javascript:alert(1)">x</a>');
  assert.equal(html, '<a>x</a>');
});
test('img 保留 src/alt，去掉 onerror', () => {
  const { html } = sanitize('<img src="https://a.com/1.png" alt="图" onerror="hack()">');
  assert.equal(html, '<img src="https://a.com/1.png" alt="图">');
});
test('粘贴去掉脚本连同内容', () => {
  assert.equal(fromPaste('<script>alert(1)</script>ok'), 'ok');
});
test('粘贴保留结构去掉样式', () => {
  const out = fromPaste('<p style="color:red">x</p>');
  assert.ok(out.includes('<p>') && !out.includes('style'));
});
test('服务端和前端同一套规则，结果一致', () => {
  const dirty = '<div style="x"><a href="javascript:1">t</a><img src="https://a.com/p.png"></div>';
  assert.equal(sanitizeIncoming(dirty).html, sanitize(dirty).html);
});
test('规则只有一份：标签由渲染能力定出', () => {
  assert.ok(ALLOWED_TAGS.includes('p') && !ALLOWED_TAGS.includes('script'));
  assert.deepEqual(TAG_ATTRS.a, ['href']);
});
test('找出外链图', () => {
  const html = '<img src="https://other.com/1.png"><img src="https://mine.com/2.png"><img src="/local.png">';
  assert.deepEqual(externalImages(html, ['mine.com']), ['https://other.com/1.png']);
});
test('转存成功的替换新地址', () => {
  const out = rehostImages('<img src="https://other.com/1.png">', {
    'https://other.com/1.png': 'https://cdn.mine.com/abc.png',
  });
  assert.ok(out.includes('cdn.mine.com'));
});
test('没转存成功的保持原样等兜底', () => {
  const out = rehostImages('<img src="https://other.com/1.png">', {});
  assert.ok(out.includes('other.com/1.png'));
});
test('加载失败换成占位图', () => {
  assert.equal(resolveImage({ src: 'https://x.com/a.png', loaded: false }, '/ph.png'), '/ph.png');
});
test('转存过的优先用新地址', () => {
  assert.equal(resolveImage({ src: 'https://x.com/a.png', rehosted: '/cdn/a.png' }, '/ph.png'), '/cdn/a.png');
});
test('https 链接安全', () => {
  assert.equal(safeLink('https://a.com').ok, true);
});
test('javascript 协议被拒', () => {
  assert.equal(safeLink('javascript:alert(1)').ok, false);
});
test('相对地址放行', () => {
  assert.equal(safeLink('/a/b').relative, true);
});
test('转纯文本保留换行', () => {
  assert.ok(toText('<p>a</p><p>b</p>').includes('\n'));
});
test('转纯文本去标签', () => {
  assert.equal(toText('<b>x</b>'), 'x');
});
test('连续换行合并', () => {
  assert.equal(toText('<p>a</p><p></p><p>b</p>'), 'a\nb');
});
