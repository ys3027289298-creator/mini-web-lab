
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { h, text, diff, render } from '../src/vdom.mjs';

test('渲染静态节点', () => {
  assert.equal(render(h('div', { id: 'a' }, [text('hi')])), '<div id="a">hi</div>');
});
test('相同节点无差异', () => {
  assert.equal(diff(h('div'), h('div')), null);
});
test('标签变化触发替换', () => {
  assert.equal(diff(h('div'), h('span')).op, 'replace');
});
test('文本变化', () => {
  assert.equal(diff(text('a'), text('b')).op, 'text');
});
test('文本相同无差异', () => {
  assert.equal(diff(text('a'), text('a')), null);
});
test('属性变化被收集', () => {
  const d = diff(h('div', { id: 1 }), h('div', { id: 2 }));
  assert.equal(d.op, 'patch');
  assert.deepEqual(d.ops[0].changes, [{ k: 'id', from: 1, to: 2 }]);
});
test('key 变化触发重挂载', () => {
  const d = diff(h('li', { key: 'a' }), h('li', { key: 'b' }));
  assert.ok(d.ops.some((o) => o.op === 'remount'));
});
test('子节点按 key 复用', () => {
  const a = h('ul', {}, [h('li', { key: 'x' }, [text('1')]), h('li', { key: 'y' }, [text('2')])]);
  const b = h('ul', {}, [h('li', { key: 'y' }, [text('2')]), h('li', { key: 'x' }, [text('1')])]);
  const d = diff(a, b);
  assert.ok(d === null || !JSON.stringify(d).includes('remove'));
});
test('删除的 key 产生 remove', () => {
  const a = h('ul', {}, [h('li', { key: 'x' })]);
  const b = h('ul', {}, []);
  const d = diff(a, b);
  assert.ok(JSON.stringify(d).includes('remove'));
});
