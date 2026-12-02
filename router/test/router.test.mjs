
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRouter } from '../src/router.mjs';

const routes = [
  { path: '/', name: 'home' },
  { path: '/users/:id', name: 'user' },
  { path: '/old', redirect: '/new' },
  { path: '/new', name: 'new' },
];

test('根路径命中', async () => {
  const r = createRouter({ routes });
  assert.equal(await r.go('#/'), true);
  assert.equal(r.current.route.name, 'home');
});
test('参数解析', async () => {
  const r = createRouter({ routes });
  await r.go('#/users/42');
  assert.equal(r.current.params.id, '42');
});
test('未匹配返回 false', async () => {
  const r = createRouter({ routes });
  assert.equal(await r.go('#/nope'), false);
});
test('守卫返回 false 阻断', async () => {
  const r = createRouter({ routes });
  r.beforeEach(() => false);
  assert.equal(await r.go('#/'), false);
  assert.equal(r.current, null);
});
test('守卫返回字符串跳转', async () => {
  const r = createRouter({ routes });
  r.beforeEach(() => '/new');
  assert.equal(await r.go('#/users/1'), true);
  assert.equal(r.current.route.name, 'new');
});
test('重定向', async () => {
  const r = createRouter({ routes });
  await r.go('#/old');
  assert.equal(r.current.route.name, 'new');
});
test('onChange 收到新状态', async () => {
  const r = createRouter({ routes });
  const seen = [];
  r.onChange((s) => seen.push(s.path));
  await r.go('#/'); await r.go('#/users/9');
  assert.deepEqual(seen, ['/', '/users/9']);
});
test('history 模式取原始路径', async () => {
  const r = createRouter({ mode: 'history', routes });
  await r.go('/users/7');
  assert.equal(r.current.params.id, '7');
});
test('匹配忽略 query 与 hash，current.path 保留原始值', async () => {
  const r = createRouter({ routes });
  assert.equal(await r.go('#/users/42?tab=1#bio'), true);
  assert.equal(r.current.route.name, 'user');
  assert.equal(r.current.path, '/users/42?tab=1#bio');
});
test('navigate 接受已解析的路径', async () => {
  const r = createRouter({ routes });
  await r.navigate('/users/8');
  assert.equal(r.current.params.id, '8');
});
test('match 暴露给外部用于守卫判断', () => {
  const r = createRouter({ routes });
  assert.equal(r.match('/users/3').route.name, 'user');
  assert.equal(r.match('/nope'), null);
});
