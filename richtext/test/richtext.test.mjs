
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitize, fromPaste, safeLink, toText } from '../src/richtext.mjs';

test('白名单内的标签保留', () => {
  assert.ok(sanitize('<p>x</p>').html.includes('<p>'));
});
test('白名单外的被去掉', () => {
  assert.equal(sanitize('<script>x</script>').html, 'x');
});
test('记录被去掉的标签', () => {
  assert.deepEqual(sanitize('<div>x</div>').removed, ['div']);
});
test('粘贴去掉样式', () => {
  assert.ok(!fromPaste('<p style="color:red">x</p>').includes('style'));
});
test('粘贴保留结构', () => {
  assert.ok(fromPaste('<p style="color:red">x</p>').includes('<p>'));
});
test('粘贴去掉脚本', () => {
  assert.equal(fromPaste('<script>alert(1)</script>ok'), 'ok');
});
test('粘贴去掉事件属性', () => {
  assert.ok(!fromPaste('<img onerror="x">').includes('onerror'));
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
