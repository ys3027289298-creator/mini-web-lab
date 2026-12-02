
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRouter } from '../src/router.mjs';
import { createStorage } from '../../storage/src/storage.mjs';
import {
  createAuthGuard, sanitizeRedirect, loginUrlWith, readRedirectFrom,
} from '../src/auth.mjs';

const BASE = 'https://app.example';

const routes = [
  { path: '/', name: 'home', meta: { public: true } },
  { path: '/login', name: 'login', meta: { public: true } },
  { path: '/docs/:section', name: 'docs', meta: { public: true } },
  { path: '/dashboard', name: 'dashboard' },
  { path: '/users/:id', name: 'user' },
];

const clock = () => { let t = 0; return { now: () => t, tick: (ms) => { t += ms; } }; };

function setup({ ready = true, ttlMs, now, allowedHosts = [] } = {}) {
  const r = createRouter({ routes });
  const c = clock();
  const storage = createStorage({ capacity: 8, now: now ?? c.now });
  const auth = createAuthGuard({
    router: r, storage, baseOrigin: BASE,
    allowedHosts, ttlMs, now: now ?? c.now,
  });
  if (ready) auth.markReady();
  return { r, storage, auth, c };
}

// —— 目标地址的传递方式 ——

test('目标编码进 login 查询参数并原样解码', () => {
  const target = '/users/42?tab=activity&x=1#bio';
  const u = loginUrlWith('/login', target);
  assert.equal(readRedirectFrom(u), target);
});

test('hash 参数不被当成普通字符丢掉', () => {
  const target = '/docs/api#section-2';
  const u = loginUrlWith('/login', target);
  assert.equal(readRedirectFrom(u), target);
  assert.equal(sanitizeRedirect(target, { baseOrigin: BASE }), target);
});

test('开放的绝对地址被拒绝', () => {
  for (const bad of [
    'https://evil.com/x',
    '//evil.com',
    '/\\evil.com',
    'javascript:alert(1)',
    '  //evil.com',
    'data:text/html,<script>',
  ]) {
    assert.equal(sanitizeRedirect(bad, { baseOrigin: BASE }), null, bad);
  }
});

test('同源绝对地址归一成站内相对路径', () => {
  assert.equal(sanitizeRedirect(`${BASE}/users/9#top`, { baseOrigin: BASE }), '/users/9#top');
});

test('白名单内的外域放行，白名单外拒绝', () => {
  const opts = { baseOrigin: BASE, allowedHosts: ['sso.example.org'] };
  assert.equal(sanitizeRedirect('https://sso.example.org/cb?t=1', opts), 'https://sso.example.org/cb?t=1');
  assert.equal(sanitizeRedirect('https://sso.example.org.evil.com/x', opts), null);
  assert.equal(sanitizeRedirect('https://evil.example.org/x', opts), null);
});

test('编码过的 // 不会被解码后绕过同源', () => {
  assert.equal(sanitizeRedirect('/%2F%2Fevil.com', { baseOrigin: BASE }), null);
  assert.equal(sanitizeRedirect('%2F%2Fevil.com', { baseOrigin: BASE }), null);
});

// —— 未登录 → 登录 → 回跳 ——

test('未登录访问受保护页会转登录并记住目标', async () => {
  const { r, auth } = setup();
  assert.equal(await r.go('#/users/42'), true);
  assert.equal(r.current.path, '/login?redirect=%2Fusers%2F42');
  assert.equal(auth.isAuthed(), false);
});

test('登录成功后回到原本要去的页面（含参数与 hash）', async () => {
  const { r, auth, storage } = setup();
  await r.go('#/users/42?tab=1#bio');
  const target = readRedirectFrom(r.current.path);
  assert.equal(target, '/users/42?tab=1#bio');
  await auth.completeLogin({ token: 'tok', redirect: target });
  assert.equal(r.current.route.name, 'user');
  assert.equal(r.current.params.id, '42');
  assert.equal(r.current.path, '/users/42?tab=1#bio');
});

test('没有目标时登录后回首页', async () => {
  const { r, auth } = setup();
  await auth.completeLogin({ token: 'tok' });
  assert.equal(r.current.route.name, 'home');
});

test('伪造的外部 redirect 在回跳时被拦下', async () => {
  const { r, auth } = setup();
  await auth.completeLogin({ token: 'tok', redirect: 'https://evil.com/phish' });
  assert.equal(r.current.route.name, 'home');
});

test('公开路由不触发登录', async () => {
  const { r } = setup();
  assert.equal(await r.go('#/docs/install'), true);
  assert.equal(r.current.route.name, 'docs');
});

test('已登录访问登录页不会被守卫再次重定向', async () => {
  const { r, auth } = setup();
  auth.setToken('tok');
  assert.equal(await r.go('#/login'), true);
  assert.equal(r.current.route.name, 'login');
});

test('白名单内目标的回跳交给外部导航', async () => {
  const seen = [];
  const r = createRouter({ routes });
  const storage = createStorage({ capacity: 8 });
  const auth = createAuthGuard({
    router: r, storage, baseOrigin: BASE,
    allowedHosts: ['sso.example.org'],
    externalNavigate: (url) => { seen.push(url); return true; },
  });
  auth.markReady();
  await auth.completeLogin({ token: 'tok', redirect: 'https://sso.example.org/cb?t=1' });
  assert.deepEqual(seen, ['https://sso.example.org/cb?t=1']);
});

test('目标已不存在时回退首页', async () => {
  const { r, auth } = setup();
  await auth.completeLogin({ token: 'tok', redirect: '/gone' });
  assert.equal(r.current.route.name, 'home');
});

// —— 路由就绪 ——

test('路由未就绪时先等待，就绪后再跳，避免 404', async () => {
  const { r, auth } = setup({ ready: false });
  const done = auth.completeLogin({ token: 'tok', redirect: '/dashboard' });
  await new Promise((res) => setTimeout(res, 5));
  assert.equal(r.current, null); // 还在等，没有提前落到 404
  auth.markReady();
  assert.equal(await done, true);
  assert.equal(r.current.route.name, 'dashboard');
});

test('markReady 幂等且可重复等待', async () => {
  const { auth } = setup({ ready: false });
  auth.markReady(); auth.markReady();
  assert.equal(await auth.whenReady(), undefined);
});

// —— 持久化的过期与登出 ——

test('令牌持久化后刷新仍为登录态', async () => {
  const { auth, storage } = setup();
  auth.setToken('tok');
  // 模拟刷新：同一份 storage 重建守卫
  const again = createAuthGuard({ router: createRouter({ routes }), storage, baseOrigin: BASE });
  assert.equal(again.isAuthed(), true);
});

test('刷新后带着令牌直接访问目标页即可命中', async () => {
  const { r, auth } = setup();
  auth.setToken('tok');
  assert.equal(await r.go('#/users/42'), true);
  assert.equal(r.current.route.name, 'user');
  assert.equal(r.current.params.id, '42');
});

test('令牌过期后判为未登录', async () => {
  const { auth, c } = setup({ ttlMs: 100 });
  auth.setToken('tok');
  c.tick(50);
  assert.equal(auth.isAuthed(), true);
  c.tick(100);
  assert.equal(auth.isAuthed(), false);
});

test('写入已过期的令牌会直接清掉而不是永久化', () => {
  const { auth, c } = setup();
  auth.setToken('tok', { expiresAt: c.now() - 1 });
  assert.equal(auth.isAuthed(), false);
});

test('登出清理令牌，后续访问重新要求登录', async () => {
  const { r, auth } = setup();
  auth.setToken('tok');
  auth.logout();
  assert.equal(auth.isAuthed(), false);
  assert.equal(await r.go('#/users/1'), true);
  assert.match(r.current.path, /^\/login/);
});

// —— 重放一致 ——

test('同一串跳转重放两次落点相同', async () => {
  const run = async () => {
    const { r, auth } = setup();
    await r.go('#/users/7');
    const target = readRedirectFrom(r.current.path);
    await auth.completeLogin({ token: 'tok', redirect: target });
    return r.current.path;
  };
  assert.equal(await run(), await run());
});
