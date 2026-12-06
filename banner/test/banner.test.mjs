
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createTtlCache,
  totalInvalidated,
  createCdnPurger,
  hashContent,
  versionedUrl,
  shouldRevalidate,
  createMessageBus,
  exposureLast7Days,
  buildConfirm,
  compareStrategies,
  createBannerSystem,
} from '../src/banner.mjs';

function clock(start = 1_000_000) { let t = start; return { now: () => t, tick: (ms) => { t += ms; } }; }

const HOUR = 60 * 60 * 1000;
const MIN = 60 * 1000;

function onlineBanner(id, { endInMs = 2 * HOUR } = {}) {
  return {
    id,
    status: 'online',
    imageBase: 'https://cdn.example.com/banner.png',
    imageUrl: 'https://cdn.example.com/banner.png?v=old',
    startAt: 0,
    endAt: 1_000_000 + endInMs,
  };
}

test('TTL 缓存：过期后读不到', () => {
  const c = clock();
  const cache = createTtlCache('x', { now: c.now });
  cache.set('k', 1, 100);
  c.tick(99);
  assert.equal(cache.get('k'), 1);
  c.tick(1);
  assert.equal(cache.get('k'), undefined);
});

test('清理范围：只清含横幅标识的键，条数为各层之和', () => {
  const a = createTtlCache('origin');
  const b = createTtlCache('cdn');
  a.set('banner:42:detail', 1, HOUR);
  a.set('banner:42:list', 2, HOUR);
  a.set('banner:7:detail', 3, HOUR);
  b.set('banner:42:detail', 1, HOUR);
  b.set('other:99', 4, HOUR);
  const removed = totalInvalidated([a, b], 'banner:42');
  assert.equal(removed, 3); // origin 2 条 + cdn 1 条
  assert.equal(a.size(), 1);
  assert.equal(b.size(), 1);
  assert.equal(a.get('banner:7:detail'), 3);
});

test('CDN 刷新按路径批量提交并受限流约束，超限顺延', () => {
  const c = clock();
  const purger = createCdnPurger({ maxPerBatch: 2, intervalMs: 1000, now: c.now });
  purger.submit(['/a', '/b', '/c', '/d', '/e']);
  assert.equal(purger.batches.length, 3);
  assert.deepEqual(purger.batches[0].paths, ['/a', '/b']);
  assert.deepEqual(purger.batches[1].paths, ['/c', '/d']);
  assert.deepEqual(purger.batches[2].paths, ['/e']);
  // 下一个时间窗口内仍受窗口容量约束
  assert.ok(purger.batches[2].at >= purger.batches[0].at);
});

test('图片地址带内容哈希：同内容同地址，改内容换地址', () => {
  const u1 = versionedUrl('https://x/b.png', 'promo-A');
  const u2 = versionedUrl('https://x/b.png', 'promo-A');
  const u3 = versionedUrl('https://x/b.png', 'promo-B');
  assert.equal(u1, u2);
  assert.notEqual(u1, u3);
  assert.match(u1, /v=[0-9a-f]{8}$/);
  assert.equal(hashContent('a').length, 8);
});

test('即将到期才触发渲染前查库校验，由结束时间定出', () => {
  const c = clock();
  const far = onlineBanner('b1', { endInMs: 5 * HOUR });
  const near = onlineBanner('b2', { endInMs: 10 * MIN });
  const offline = { ...near, id: 'b3', status: 'offline' };
  assert.equal(shouldRevalidate(far, c.now(), { nearWindowMs: 30 * MIN }), false);
  assert.equal(shouldRevalidate(near, c.now(), { nearWindowMs: 30 * MIN }), true);
  assert.equal(shouldRevalidate(offline, c.now(), { nearWindowMs: 30 * MIN }), false);
  c.tick(11 * MIN); // 已过结束时间
  assert.equal(shouldRevalidate(near, c.now(), { nearWindowMs: 30 * MIN }), false);
});

test('消息总线：多消费方收到下线事件，失败重试后仍失败则告警不丢', async () => {
  const bus = createMessageBus({ retries: 2 });
  const got = [];
  let flakyFails = 2;
  bus.subscribe('banner.status_changed', (msg) => { got.push(['price', msg.id]); });
  bus.subscribe('banner.status_changed', () => {
    if (flakyFails-- > 0) throw new Error('boom');
  });
  const results = await bus.publish({ topic: 'banner.status_changed', id: 'b1', status: 'offline' });
  assert.deepEqual(results, [true, true]); // 第二个消费方重试后成功
  assert.equal(bus.alerts.length, 0);

  let alwaysFails = () => { throw new Error('dead'); };
  bus.subscribe('banner.status_changed', alwaysFails);
  await bus.publish({ topic: 'banner.status_changed', id: 'b2', status: 'offline' });
  assert.equal(bus.alerts.length, 1);
  assert.equal(bus.alerts[0].id, 'b2');
});

test('二次确认内容含影响页面与近七天曝光量', () => {
  const c = clock();
  const day = 24 * HOUR;
  const tracks = [
    { at: c.now() - day, count: 100 },
    { at: c.now() - 2 * day, count: 200 },
    { at: c.now() - 10 * day, count: 9999 }, // 超出近七天，不计
  ];
  const confirm = buildConfirm(
    { bannerId: 'b1', from: 'online', to: 'offline', pages: ['home', 'channel'] },
    { trackEvents: tracks, now: c.now },
  );
  assert.equal(confirm.requiresConfirm, true);
  assert.equal(confirm.estimatedExposure, 300);
  assert.deepEqual(confirm.pages, ['home', 'channel']);
  assert.match(confirm.token, /^confirm:b1:/);
});

test('方案对照：主动刷新及时性更优，短 TTL 源站负载更高', () => {
  const cmp = compareStrategies({ ttlMs: HOUR, writePerDay: 100, baseRps: 1000 });
  assert.equal(cmp.pickByTimeliness, 'active_refresh');
  assert.ok(cmp.options[1].originRps > cmp.options[0].originRps);
  assert.equal(cmp.options[0].lagMs, 200);
  assert.equal(cmp.options[1].lagMs, HOUR / 2);
});

test('事故复现与修复：改状态联动清缓存后，首页立即不再展示', async () => {
  const c = clock();
  const sys = createBannerSystem({ now: c.now, originTtlMs: 12 * HOUR, cdnTtlMs: 24 * HOUR });
  sys.create(onlineBanner('b1'));
  // 首访把横幅灌进 CDN 与源站两层缓存
  assert.equal(sys.render('b1').shown, true);
  assert.equal(sys.calls.cdnHit, 0);
  sys.render('b1');
  assert.equal(sys.calls.cdnHit, 1); // 第二次走 CDN

  // 旧逻辑的错误现象：只改库不清缓存 -> 仍展示（这里直接证明修复前的隐患位置）
  sys.db.get('b1').status = 'offline';
  assert.equal(sys.render('b1').shown, true);

  // 修复：走联动下线，两层缓存被清、CDN 收到刷新
  sys.db.get('b1').status = 'online'; // 还原，模拟从正常状态发起下线
  const token = buildConfirm({ bannerId: 'b1', from: 'online', to: 'offline', pages: ['home'] }).token;
  const res = await sys.takeOffline('b1', { confirmToken: token, expectedToken: token, imageContent: 'new-image' });
  assert.equal(res.ok, true);
  assert.equal(res.removed, 2); // 源站 + CDN 各一条
  assert.equal(sys.purger.batches.length, 1);
  assert.deepEqual(sys.purger.batches[0].paths, ['/api/banner/b1']);
  assert.equal(sys.render('b1').shown, false);
  // 图片地址已换版本号，浏览器强缓存不再命中旧图
  assert.match(sys.db.get('b1').imageUrl, /v=[0-9a-f]{8}$/);
  assert.notEqual(sys.db.get('b1').imageUrl, 'https://cdn.example.com/banner.png?v=old');
});

test('缺少二次确认拒绝下线', async () => {
  const sys = createBannerSystem();
  sys.create(onlineBanner('b1'));
  const res = await sys.takeOffline('b1', { confirmToken: null, expectedToken: 'confirm:x' });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'confirm_required');
  assert.equal(sys.db.get('b1').status, 'online');
});

test('下线事件同时投递给横幅服务与价格服务，价格可随事件恢复', async () => {
  const sys = createBannerSystem();
  sys.create(onlineBanner('b1'));
  const priceService = { restored: [] };
  sys.subscribe('banner.status_changed', (msg) => {
    if (msg.status === 'offline') priceService.restored.push(msg.id);
  });
  sys.subscribe('banner.status_changed', () => { /* 横幅服务自身消费 */ });
  const token = 't';
  await sys.takeOffline('b1', { confirmToken: token, expectedToken: token });
  assert.deepEqual(priceService.restored, ['b1']);
});

test('重放幂等：同一次下线执行两次，展示状态一致且不重复发事件', async () => {
  const sys = createBannerSystem();
  sys.create(onlineBanner('b1'));
  let events = 0;
  sys.subscribe('banner.status_changed', () => { events++; });
  const token = 't';
  const first = await sys.takeOffline('b1', { confirmToken: token, expectedToken: token });
  const second = await sys.takeOffline('b1', { confirmToken: token, expectedToken: token });
  assert.equal(first.idempotent, false);
  assert.equal(second.idempotent, true);
  assert.equal(events, 1);
  assert.equal(sys.render('b1').shown, false);
  assert.equal(sys.render('b1').shown, false);
});

test('渲染前兜底：缓存未失效时，即将到期的横幅查库拦截下线状态', () => {
  const c = clock();
  const sys = createBannerSystem({ now: c.now, nearWindowMs: 30 * MIN });
  sys.create(onlineBanner('b1', { endInMs: 10 * MIN }));
  sys.render('b1'); // 灌缓存
  // 任何一环失效：库里已下线，但两层缓存都还在
  sys.db.get('b1').status = 'offline';
  const res = sys.render('b1');
  assert.equal(res.shown, false);
  assert.equal(res.reason, 'revalidated_offline');
  assert.ok(sys.calls.db >= 2); // 兜底确实回源查库
});

test('非即将到期不查库，避免每次渲染打数据库', () => {
  const sys = createBannerSystem();
  sys.create(onlineBanner('b1', { endInMs: 5 * HOUR }));
  sys.render('b1');
  const dbAfterWarm = sys.calls.db;
  sys.render('b1');
  sys.render('b1');
  assert.equal(sys.calls.db, dbAfterWarm); // 后续不再查库
});

test('TTL 自然到期仍是最后防线：12 小时源站、24 小时 CDN 后回源', () => {
  const c = clock();
  const sys = createBannerSystem({ now: c.now, originTtlMs: 12 * HOUR, cdnTtlMs: 24 * HOUR });
  sys.create(onlineBanner('b1'));
  sys.render('b1');
  sys.db.get('b1').status = 'offline';
  c.tick(12 * HOUR + 1); // 源站缓存过期，CDN 还在
  assert.equal(sys.render('b1').shown, true); // CDN 24h 仍命中旧内容
  c.tick(12 * HOUR); // 累计 24h+，CDN 也过期
  assert.equal(sys.render('b1').shown, false); // 回源拿到 offline
});
