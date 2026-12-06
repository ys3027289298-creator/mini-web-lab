import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mountCarousel,
  decideDegrade,
  adjacentRange,
  planImage,
  step,
  swipe,
  preload,
} from '../src/carousel.mjs';

// ---------- 假环境：定时器、时钟、帧调度、可见性、宿主 ----------

function fakeTimers() {
  let nextId = 1;
  const intervals = new Map();
  const timeouts = new Map();
  return {
    setInterval(fn, ms) { const id = nextId++; intervals.set(id, { fn, ms }); return id; },
    clearInterval(id) { intervals.delete(id); },
    setTimeout(fn, ms) { const id = nextId++; timeouts.set(id, { fn, ms }); return id; },
    clearTimeout(id) { timeouts.delete(id); },
    counts() { return { intervals: intervals.size, timeouts: timeouts.size }; },
    fireIntervals() { for (const { fn } of [...intervals.values()]) fn(); },
    fireTimeouts() {
      const due = [...timeouts.entries()];
      timeouts.clear();
      for (const [, { fn }] of due) fn();
    },
  };
}

function fakeClock(start = 0) {
  let value = start;
  return { now: () => value, advance(ms) { value += ms; }, set(ms) { value = ms; } };
}

function fakeScheduler(clock) {
  let nextId = 1;
  const queue = new Map();
  return {
    request(cb) { const id = nextId++; queue.set(id, cb); return id; },
    cancel(id) { queue.delete(id); },
    pending() { return queue.size; },
    flush(frameMs = 16, max = 1000) {
      let n = 0;
      while (queue.size && n++ < max) {
        const [id, cb] = queue.entries().next().value;
        queue.delete(id);
        clock.advance(frameMs);
        cb();
      }
      return n;
    },
  };
}

function fakeEmitter() {
  const handlers = new Map();
  return {
    style: {},
    hidden: false,
    addEventListener(type, fn) {
      if (!handlers.has(type)) handlers.set(type, new Set());
      handlers.get(type).add(fn);
    },
    removeEventListener(type, fn) { handlers.get(type)?.delete(fn); },
    fire(type, e = {}) { for (const fn of [...(handlers.get(type) ?? [])]) fn(e); },
    handlerCount() { let n = 0; for (const s of handlers.values()) n += s.size; return n; },
  };
}

const ITEMS = (n = 5) => Array.from({ length: n }, (_, i) => ({
  src: `http://cdn/p${i}_{width}.jpg`,
  widths: [320, 640, 1280],
}));

function harness(overrides = {}) {
  const timers = fakeTimers();
  const clock = fakeClock(1000);
  const scheduler = fakeScheduler(clock);
  const host = fakeEmitter();
  const visibility = fakeEmitter();
  const gesture = fakeEmitter();
  const created = [];
  const released = [];
  const options = {
    items: ITEMS(),
    width: 320,
    height: 180,
    dpr: 1,
    device: { memoryTier: 4 },
    timers,
    scheduler,
    now: clock.now,
    visibility,
    gestureTarget: gesture,
    createImage: ({ key, plan }) => {
      const ref = {
        key,
        src: plan.src,
        width: plan.width,
        releaseCount: 0,
        release() { this.src = null; this.releaseCount++; released.push(key); },
      };
      created.push(ref);
      return ref;
    },
    ...overrides,
  };
  const imageFactory = options.createImage;
  const c = mountCarousel(host, options);
  return { c, host, visibility, gesture, timers, clock, scheduler, created, released,
    imageFactory, items: options.items };
}

// ---------- 纯函数 ----------

test('低内存等级触发降级：关自动播放', () => {
  const d = decideDegrade({ memoryTier: 1 });
  assert.equal(d.autoPlay, false);
  assert.equal(d.reason, 'low_memory');
});
test('内存充足不降级', () => {
  const d = decideDegrade({ memoryTier: 4 });
  assert.equal(d.autoPlay, true);
  assert.equal(d.reason, null);
});
test('设备内存未知时按默认不降级', () => {
  assert.equal(decideDegrade({}).autoPlay, true);
});

test('慢速滑动只留当前与相邻', () => {
  assert.deepEqual(adjacentRange(0, 5, 0).sort(), [0, 1, 4]);
});
test('快速滑动扩大相邻范围', () => {
  const r = adjacentRange(5, 20, 1600); // 半径 1+2=3
  assert.equal(r.length, 7);
  assert.ok(r.includes(5));
});
test('滑动速度只扩大半径，不偏置窗口', () => {
  const r = adjacentRange(0, 20, -1600);
  assert.ok(r.includes(19));
  assert.ok(r.includes(3));
  assert.ok(r.includes(17));
});
test('半径不超过总数', () => {
  assert.deepEqual(adjacentRange(0, 2, 9999).sort(), [0, 1]);
});
test('总数为零返回空', () => {
  assert.deepEqual(adjacentRange(0, 0, 0), []);
});
test('NaN 速度按零处理', () => {
  assert.deepEqual(adjacentRange(0, 5, NaN).sort(), [0, 1, 4]);
});

test('按显示宽度与 dpr 选最小够用的图', () => {
  assert.equal(planImage(ITEMS(1)[0], { displayWidth: 300, dpr: 2 }).width, 640);
});
test('无 widths 时使用服务端原地址', () => {
  const p = planImage({ src: 'http://cdn/a.jpg' }, { displayWidth: 300, dpr: 1 });
  assert.equal(p.src, 'http://cdn/a.jpg');
});
test('像素预算封顶请求宽度', () => {
  const p = planImage(ITEMS(1)[0], { displayWidth: 5000, dpr: 2, maxPixels: 10_000 });
  assert.equal(p.width, 320); // ceil(sqrt(10000)) = 100，最小档 320
  assert.ok(p.src.includes('320'));
});

test('索引循环与滑动阈值保持原行为', () => {
  assert.equal(step(2, 3, 1), 0);
  assert.equal(swipe(10, { threshold: 50 }).changed, false);
  assert.deepEqual(preload(0, 5, { radius: 1 }).sort(), [0, 1, 4]);
});

// ---------- 挂载：懒加载与销毁 ----------

test('初始只加载当前与相邻两张', () => {
  const h = harness();
  assert.equal(h.c.live().images, 3);
  assert.deepEqual(h.c.images().map((x) => x.key).sort(), [0, 1, 4]);
});

test('长列表不会一次性全部进内存', () => {
  const h = harness({ items: ITEMS(100) });
  assert.equal(h.c.live().images, 3);
  h.c.goTo(50);
  assert.equal(h.c.live().images, 3);
  assert.ok(h.released.length >= 3);
});

test('切换先释放窗口外的图再创建新窗口', () => {
  const h = harness();
  h.c.goTo(1);
  assert.deepEqual(h.c.images().map((x) => x.key).sort(), [0, 1, 2]);
  assert.deepEqual(h.released, [4]);
  assert.equal(h.created.find((x) => x.key === 4).releaseCount, 1);
});

test('快速滑动扩大预加载窗口', () => {
  const h = harness({ items: ITEMS(20) });
  h.c.swipe(-400, 2000);
  const keys = h.c.images().map((x) => x.key);
  assert.ok(keys.length > 3);
  assert.ok(keys.length <= 7);
});

test('destroy 后定时器/监听/图片/帧全部归零', () => {
  const h = harness();
  h.c.goTo(2); // 用户操作触发暂停，留下一个恢复定时器
  assert.equal(h.c.live().timers, 1);
  const live = h.c.destroy();
  assert.deepEqual(live, { timers: 0, listeners: 0, images: 0, frames: 0 });
  assert.equal(h.timers.counts().intervals, 0);
  assert.equal(h.timers.counts().timeouts, 0);
  assert.equal(h.visibility.handlerCount(), 0);
  assert.equal(h.gesture.handlerCount(), 0);
  assert.ok(h.released.length >= 3); // 已创建的全部释放
  for (const ref of h.created) assert.equal(ref.src, null);
});

test('destroy 幂等，重复调用不报错且仍有零泄漏', () => {
  const h = harness();
  h.c.destroy();
  assert.deepEqual(h.c.destroy(), { timers: 0, listeners: 0, images: 0, frames: 0 });
  assert.deepEqual(h.c.live(), { timers: 0, listeners: 0, images: 0, frames: 0 });
});

test('旧图不会残留：切换后旧对象的 release 只执行一次', () => {
  const h = harness();
  h.c.goTo(1);
  h.c.goTo(2);
  const old = h.created.find((x) => x.key === 4);
  assert.equal(old.releaseCount, 1);
  assert.equal(old.src, null);
});

test('同一图源切换窗口时复用，不重建', () => {
  const h = harness();
  const key1 = h.created.find((x) => x.key === 1);
  h.c.goTo(1);
  assert.equal(h.created.find((x) => x.key === 1), key1);
  assert.ok(!h.released.includes(1));
});

test('服务端地址变化时先销毁旧对象再重建', () => {
  const h = harness();
  h.items[1].src = 'http://cdn/new.jpg';
  const old = h.created.find((x) => x.key === 1);
  h.c.refresh();
  assert.equal(old.src, null);
  assert.equal(old.releaseCount, 1);
  assert.equal(h.c.images().find((x) => x.key === 1).src, 'http://cdn/new.jpg');
});

test('非法配置整份拒绝且不留副作用', () => {
  const timers = fakeTimers();
  assert.throws(
    () => mountCarousel({ style: {} }, { items: [{ width: 100 }], timers }),
    TypeError,
  );
  assert.equal(timers.counts().intervals, 0);
  assert.equal(timers.counts().timeouts, 0);
});

test('widths 但 src 缺占位符被拒绝', () => {
  assert.throws(
    () => mountCarousel({ style: {} }, { items: [{ src: 'a.jpg', widths: [320] }], timers: fakeTimers() }),
    TypeError,
  );
});

test('timers 缺少必需方法时拒绝挂载', () => {
  assert.throws(
    () => mountCarousel({ style: {} }, { items: ITEMS(), timers: {} }),
    TypeError,
  );
});

// ---------- 动画：只碰合成层属性 ----------

test('动画只写 transform，不碰布局属性', () => {
  const h = harness();
  h.c.goTo(1); // 动画从 0 起步，终点才是 -320
  h.scheduler.flush();
  assert.equal(h.host.style.transform, 'translate3d(-320px, 0px, 0px)');
  assert.equal(h.host.style.left, undefined);
  assert.equal(h.host.style.top, undefined);
  assert.equal(h.host.style.marginLeft, undefined);
  assert.equal(h.host.style.width, undefined);
});

test('动画帧结束后到达终点且帧不残留', () => {
  const h = harness();
  h.c.goTo(2);
  h.scheduler.flush();
  assert.equal(h.scheduler.pending(), 0);
  assert.equal(h.c.live().frames, 0);
  assert.equal(h.host.style.transform, 'translate3d(-640px, 0px, 0px)');
});

test('减少动效时直接跳到终点，不排帧', () => {
  const h = harness({ prefersReducedMotion: true });
  h.c.goTo(2);
  assert.equal(h.scheduler.pending(), 0);
  assert.equal(h.host.style.transform, 'translate3d(-640px, 0px, 0px)');
});

test('拖动只更新 transform，松手回弹或切换', () => {
  const h = harness();
  h.gesture.fire('pointerdown', { clientX: 200 });
  h.gesture.fire('pointermove', { clientX: 180 });
  assert.equal(h.host.style.transform, 'translate3d(-20px, 0px, 0px)');
  h.gesture.fire('pointerup', { clientX: 180 });
  assert.equal(h.c.index, 0); // 位移不足阈值，回弹
  h.scheduler.flush();
  assert.equal(h.host.style.transform, 'translate3d(0px, 0px, 0px)');
});

test('左滑超过阈值切到下一张', () => {
  const h = harness();
  h.gesture.fire('pointerdown', { clientX: 300 });
  h.gesture.fire('pointerup', { clientX: 100 });
  assert.equal(h.c.index, 1);
  h.scheduler.flush();
  assert.equal(h.host.style.transform, 'translate3d(-320px, 0px, 0px)');
});

// ---------- 自动播放与可见性 ----------

test('低内存设备挂载后没有自动播放定时器', () => {
  const h = harness({ device: { memoryTier: 1 } });
  assert.equal(h.c.autoPlay, false);
  assert.equal(h.c.degradeReason, 'low_memory');
  assert.equal(h.timers.counts().intervals, 0);
  assert.equal(h.c.live().timers, 0);
});

test('正常设备只有一个自动播放定时器', () => {
  const h = harness();
  assert.equal(h.c.autoPlay, true);
  assert.equal(h.timers.counts().intervals, 1);
  assert.equal(h.c.live().timers, 1);
});

test('自动播放 tick 前进并更新懒加载窗口', () => {
  const h = harness();
  h.timers.fireIntervals();
  assert.equal(h.created.some((x) => x.key === 2), true);
  assert.equal(h.c.live().images, 3);
  assert.equal(h.timers.counts().intervals, 1); // 不会越切越多
});

test('用户操作后暂停自动播放，恢复后仍只有一个定时器', () => {
  const h = harness({ pauseAfterUserMs: 5000 });
  h.c.next();
  assert.equal(h.timers.counts().intervals, 0);
  assert.equal(h.timers.counts().timeouts, 1);
  assert.equal(h.c.live().timers, 1);
  h.clock.advance(5000);
  h.timers.fireTimeouts(); // 暂停结束，重建 interval
  assert.equal(h.timers.counts().intervals, 1);
  assert.equal(h.timers.counts().timeouts, 0);
  assert.equal(h.c.live().timers, 1);
});

test('后台隐藏时暂停，回到前台恢复', () => {
  const h = harness();
  h.visibility.hidden = true;
  h.visibility.fire('visibilitychange');
  assert.equal(h.timers.counts().intervals, 0);
  assert.equal(h.c.live().frames, 0);
  h.c.goTo(2); // 隐藏时切换也不排帧；用户操作留下暂停期，恢复时先等暂停
  assert.equal(h.scheduler.pending(), 0);
  h.visibility.hidden = false;
  h.visibility.fire('visibilitychange');
  assert.equal(h.c.live().timers, 1); // 只有暂停恢复定时器
  h.clock.advance(5000);
  h.timers.fireTimeouts();
  assert.equal(h.timers.counts().intervals, 1);
});

test('挂载时已隐藏则不起定时器', () => {
  const h = harness({ visibility: Object.assign(fakeEmitter(), { hidden: true }) });
  assert.equal(h.timers.counts().intervals, 0);
});

test('隐藏会取消进行中的动画帧', () => {
  const h = harness();
  h.c.goTo(1);
  assert.equal(h.scheduler.pending(), 1);
  h.visibility.hidden = true;
  h.visibility.fire('visibilitychange');
  assert.equal(h.scheduler.pending(), 0);
  h.visibility.hidden = false;
  h.visibility.fire('visibilitychange');
  assert.equal(h.scheduler.pending(), 1); // 恢复动画
  h.scheduler.flush();
  assert.equal(h.host.style.transform, 'translate3d(-320px, 0px, 0px)');
});

// ---------- 综合不变式 ----------

test('任何切换序列后存活的可释放对象数都受控', () => {
  const h = harness({ items: ITEMS(30) });
  for (let i = 0; i < 20; i++) h.c.next();
  const live = h.c.live();
  assert.ok(live.images <= 3);
  assert.ok(live.timers <= 2);
  assert.ok(live.frames <= 1);
  assert.equal(live.listeners, 5); // 4 个手势 + 1 个可见性
  h.c.destroy();
  assert.deepEqual(h.c.live(), { timers: 0, listeners: 0, images: 0, frames: 0 });
});
