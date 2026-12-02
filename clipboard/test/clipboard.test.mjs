
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canWrite, fallbackCopy, payload, sanitizePasted, truncate } from '../src/clipboard.mjs';

test('已授权可写', () => {
  assert.equal(canWrite('granted'), true);
});
test('待询问也可试', () => {
  assert.equal(canWrite('prompt'), true);
});
test('拒绝不可写', () => {
  assert.equal(canWrite('denied'), false);
});

test('降级复制成功', () => {
  assert.equal(fallbackCopy({ execCommand: () => true }, 'x').ok, true);
});
test('降级失败报错', () => {
  assert.equal(fallbackCopy({ execCommand: () => false }, 'x').reason, 'failed');
});
test('无降级接口', () => {
  assert.equal(fallbackCopy({}, 'x').reason, 'no_fallback');
});

test('纯文本载荷', () => {
  assert.deepEqual(payload({ text: 'hi' }), { 'text/plain': 'hi' });
});
test('富文本同时给纯文本', () => {
  const p = payload({ html: '<b>x</b>', text: 'x' });
  assert.ok(p['text/html'] && p['text/plain']);
});
test('空载荷为 null', () => {
  assert.equal(payload({}), null);
});

test('剥离脚本', () => {
  assert.ok(!sanitizePasted('<script>bad()</script>ok').includes('script'));
});
test('剥离内联事件', () => {
  assert.ok(!sanitizePasted('<div onclick="x()">a</div>').includes('onclick'));
});
test('剥离样式', () => {
  assert.ok(!sanitizePasted('<p style="color:red">a</p>').includes('style'));
});
test('正常内容保留', () => {
  assert.equal(sanitizePasted('<b>hi</b>'), '<b>hi</b>');
});

test('未超长原样', () => {
  assert.equal(truncate('abc', 10), 'abc');
});
test('超长被截断', () => {
  assert.equal(truncate('abcdef', 3), 'abc');
});
