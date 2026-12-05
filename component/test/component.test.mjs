
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defineComponent, createErrorBoundary } from '../src/component.mjs';

test('渲染使用 state 与 props', () => {
  const C = defineComponent({
    props: { title: { required: true } },
    setup: () => ({ n: 1 }),
    render: (s) => `${s.props.title}-${s.n}`,
  });
  assert.equal(C.mount({ title: 'x' }).render(), 'x-1');
});
test('缺必填 props 抛错', () => {
  const C = defineComponent({ name: 'Card', props: { id: { required: true } }, render: () => '' });
  assert.throws(() => C.mount({}), /Card 缺少 props: id/);
});
test('非必填可省略', () => {
  const C = defineComponent({ props: { x: {} }, render: (s) => String(s.props.x) });
  assert.equal(C.mount({}).render(), 'undefined');
});
test('onMount 在 mounted 时执行', async () => {
  let called = 0;
  const C = defineComponent({ setup: (ctx) => { ctx.onMount(() => { called++; }); return {}; }, render: () => '' });
  const inst = C.mount({});
  assert.equal(called, 0);
  await inst.mounted();
  assert.equal(called, 1);
});
test('多个 onMount 按序执行', async () => {
  const order = [];
  const C = defineComponent({ setup: (ctx) => {
    ctx.onMount(async () => order.push('a'));
    ctx.onMount(async () => order.push('b'));
    return {};
  }, render: () => '' });
  await C.mount({}).mounted();
  assert.deepEqual(order, ['a', 'b']);
});
test('错误边界捕获并返回兜底', async () => {
  const b = createErrorBoundary((e) => `err:${e.message}`);
  assert.equal(await b.run(async () => { throw new Error('x'); }), 'err:x');
});
test('错误边界正常放行', async () => {
  const b = createErrorBoundary(() => 'fallback');
  assert.equal(await b.run(async () => 'ok'), 'ok');
});
