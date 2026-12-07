
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MIN_DISPLAY_MS, MAX_SHIFT_PX,
  shouldShow, flickerGuard, viewState,
  createHeightProfileCache, afterFirstPaint, measureProfile, getOrMeasureProfile,
  skeletonHeight, layoutShift, aligned, imageReserve, profileStable, swapFrame,
  chooseStrategy, shape, blockHeight,
} from '../src/skeleton.mjs';

// ---------- 问题二：最短展示时长 250ms ----------

test('最短展示时长取人眼闪烁阈值 250ms', () => {
  assert.equal(MIN_DISPLAY_MS, 250);
});

test('加载中且够久显示', () => {
  assert.equal(shouldShow({ loading: true, waitedMs: 400 }).show, true);
});
test('加载中但太快不显示', () => {
  assert.equal(shouldShow({ loading: true, waitedMs: 100 }).reason, 'too_fast');
});
test('内容就绪但没到最短时间仍显示', () => {
  assert.equal(shouldShow({ loading: false, contentReady: true, waitedMs: 100 }).reason, 'min_time');
});
test('内容就绪且超过最短时间隐藏', () => {
  assert.equal(shouldShow({ loading: false, contentReady: true, waitedMs: 500 }).show, false);
});
test('未加载完也不显示', () => {
  assert.equal(shouldShow({ loading: false }).show, false);
});
test('数据 200ms 回来：低于阈值不显示骨架，避免闪一下', () => {
  assert.equal(flickerGuard(200), false);
});
test('数据 300ms 回来：超过阈值正常显示', () => {
  assert.equal(flickerGuard(300), true);
});

// ---------- 问题三：错误态与加载中分开，判据是请求有没有返回 ----------

test('请求在途是 pending，骨架归它管', () => {
  assert.equal(viewState({ started: true, settled: false }), 'pending');
});
test('请求已返回且失败是 error，骨架不再转', () => {
  assert.equal(viewState({ started: true, settled: true, error: true }), 'error');
});
test('成功但无数据是 empty', () => {
  assert.equal(viewState({ started: true, settled: true, error: false, hasData: false }), 'empty');
});
test('成功且有数据是 content', () => {
  assert.equal(viewState({ started: true, settled: true, error: false, hasData: true }), 'content');
});
test('未发请求是 idle', () => {
  assert.equal(viewState({ started: false, settled: false }), 'idle');
});
test('shouldShow 在错误态直接让位，不参与最短时长', () => {
  const r = shouldShow({ loading: false, error: true, waitedMs: 10, contentReady: false });
  assert.deepEqual(r, { show: false, reason: 'error' });
});

// ---------- 问题一：行高由真实测量值定出，渲染后测量、按版本缓存 ----------

// 假 DOM：只实现 measureProfile 用到的 querySelectorAll / getBoundingClientRect
function fakeRow(top, height) {
  return {
    getBoundingClientRect() { return { top, height, bottom: top + height }; },
  };
}
function fakeList(heights, { gap = 8, startTop = 0 } = {}) {
  const rows = [];
  let top = startTop;
  for (const h of heights) {
    rows.push(fakeRow(top, h));
    top += h + gap;
  }
  return { querySelectorAll: () => rows };
}

test('逐行测量：图片行和表格行高度不同，各自留档而不是套 60px', () => {
  const p = measureProfile(fakeList([120, 48, 48, 96]));
  assert.deepEqual(p.heights, [120, 48, 48, 96]);
  assert.equal(p.rows, 4);
  assert.equal(p.gap, 8);
  // 120+48+48+96 + 3*8
  assert.equal(p.totalHeight, 336);
});

test('空列表量不出档案，返回 null', () => {
  assert.equal(measureProfile({ querySelectorAll: () => [] }), null);
});

test('测量必须在首次渲染之后：afterFirstPaint 走两层帧回调', async () => {
  const calls = [];
  const raf = (cb) => { calls.push('raf'); return cb(); };
  await afterFirstPaint({ raf });
  assert.equal(calls.length, 2);
});

test('缓存未命中时先等首帧再测量并回写', async () => {
  const storage = new Map();
  const cache = createHeightProfileCache({ version: 'v9', storage });
  const order = [];
  const raf = (cb) => { order.push('raf'); cb(); };
  const root = {
    querySelectorAll: () => { order.push('measure'); return fakeList([80, 80]).querySelectorAll(); },
  };
  const { profile, cached } = await getOrMeasureProfile('feed', { cache, rootEl: root, raf });
  assert.equal(cached, false);
  assert.equal(profile.rows, 2);
  // 两帧回调必须全部发生在 DOM 测量之前，渲染前测量会拿到占位高度
  assert.deepEqual(order, ['raf', 'raf', 'measure']);
  // 回写后第二次重放命中缓存，不再触发测量
  const again = await getOrMeasureProfile('feed', {
    cache,
    rootEl: { querySelectorAll: () => { throw new Error('命中缓存不应再测量'); } },
    raf,
  });
  assert.equal(again.cached, true);
  assert.deepEqual(again.profile.heights, [80, 80]);
});

test('同一页面重放两次给出同样的骨架高度', () => {
  const cache = createHeightProfileCache({ version: 'v1' });
  const root = fakeList([100, 60, 60]);
  const first = measureProfile(root);
  cache.set('page-a', first);
  const hit = cache.get('page-a');
  assert.equal(hit.hit, true);
  assert.equal(skeletonHeight(hit.profile), skeletonHeight(first));
  assert.equal(skeletonHeight(first), 100 + 60 + 60 + 8 * 2);
});

test('缓存按版本隔离：改版后旧测量值作废', () => {
  const storage = new Map();
  const oldCache = createHeightProfileCache({ version: 'v1', storage });
  oldCache.set('feed', { rows: 1, heights: [60], gap: 0, totalHeight: 60 });
  const newCache = createHeightProfileCache({ version: 'v2', storage });
  assert.equal(newCache.get('feed').hit, false);
});

test('缓存支持 localStorage 形态（JSON 序列化）', () => {
  const mem = {};
  const ls = {
    getItem: (k) => (k in mem ? mem[k] : null),
    setItem: (k, v) => { mem[k] = String(v); },
    removeItem: (k) => { delete mem[k]; },
  };
  const cache = createHeightProfileCache({ version: 'v1', storage: ls });
  cache.set('feed', { rows: 2, heights: [72, 72], gap: 8, totalHeight: 152 });
  const hit = cache.get('feed');
  assert.equal(hit.hit, true);
  assert.deepEqual(hit.profile.heights, [72, 72]);
  assert.equal(hit.profile.version, 'v1');
});

test('invalidate 只清当前版本的键', () => {
  const storage = new Map();
  const v1 = createHeightProfileCache({ version: 'v1', storage });
  const v2 = createHeightProfileCache({ version: 'v2', storage });
  v1.set('a', { rows: 1, heights: [10], gap: 0, totalHeight: 10 });
  v2.set('a', { rows: 1, heights: [20], gap: 0, totalHeight: 20 });
  v1.invalidate();
  assert.equal(v1.get('a').hit, false);
  assert.equal(v2.get('a').hit, true);
});

// ---------- 位移：骨架总高 - 真实总高，目标 < 20px ----------

test('位移量就是两个总高之差的绝对值', () => {
  assert.equal(layoutShift(600, 420), 180); // 投诉现场：平均上跳 180px
});

test('写死 60px 行高在混排内容下位移超标', () => {
  // 骨架：3 行 × 60 + 2 间距 = 196；真实测量档案总高 336
  const fakeSkeleton = blockHeight(60, 3, 8);
  const real = measureProfile(fakeList([120, 48, 48, 96]));
  const r = aligned(fakeSkeleton, real.totalHeight);
  assert.equal(r.ok, false);
  assert.ok(r.shift > MAX_SHIFT_PX);
});

test('按测量档案还原骨架高度，位移降到阈值内', () => {
  const real = measureProfile(fakeList([120, 48, 48, 96]));
  const r = aligned(skeletonHeight(real), real.totalHeight, { maxShift: 20 });
  assert.equal(r.ok, true);
  assert.equal(r.shift, 0);
});

test('20px 以内判定对齐', () => {
  assert.equal(aligned(300, 315).ok, true);
  assert.equal(aligned(300, 321).ok, false);
});

// ---------- 图片高度要等加载完才知道 ----------

test('已知宽高比：骨架阶段直接预留图片高度', () => {
  const r = imageReserve({ width: 320, aspectRatio: 16 / 9 });
  assert.equal(r.pending, false);
  assert.equal(r.height, 180);
});
test('无宽高比且未加载：高度待定，测量必须推迟', () => {
  const r = imageReserve({ width: 320, aspectRatio: null, loaded: false });
  assert.deepEqual(r, { height: null, pending: true });
});
test('图片已加载：不再预留', () => {
  assert.deepEqual(imageReserve({ width: 320, aspectRatio: 16 / 9, loaded: true }), { height: null, pending: false });
});
test('还有图片没加载完时档案不可用，不能缓存', () => {
  const p = measureProfile(fakeList([100, 100]));
  assert.equal(profileStable(p, { pendingImages: 1 }).ok, false);
  assert.equal(profileStable(p, { pendingImages: 0 }).ok, true);
  assert.equal(profileStable(null).ok, false);
});

// ---------- 切换帧 ----------

test('未加载完保持 shimmer', () => {
  assert.equal(swapFrame({ loaded: false, painted: false, skeletonTotal: 100, contentTotal: 100 }).phase, 'shimmer');
});
test('加载完但首帧没画完：holding，不提前卸骨架', () => {
  assert.equal(swapFrame({ loaded: true, painted: false, skeletonTotal: 100, contentTotal: 100 }).phase, 'holding');
});
test('同帧切换为 content，并上报对齐结果与位移', () => {
  const r = swapFrame({ loaded: true, painted: true, skeletonTotal: 336, contentTotal: 336 });
  assert.equal(r.phase, 'content');
  assert.equal(r.aligned, true);
  assert.equal(r.shift, 0);
});

// ---------- 两条路各算一次：白屏 vs 骨架 ----------

test('请求快于 250ms：骨架必闪，选空白', () => {
  const r = chooseStrategy({ waitMs: 120, skeletonTotal: 300, contentTotal: 300 });
  assert.equal(r.strategy, 'blank');
  assert.equal(r.reason, 'too_fast');
});
test('请求慢且骨架对齐：骨架代价接近零，选骨架', () => {
  const r = chooseStrategy({ waitMs: 800, skeletonTotal: 336, contentTotal: 336 });
  assert.equal(r.strategy, 'skeleton');
  assert.equal(r.cost, 0);
});
test('请求慢但骨架对不齐、抖动代价更高：选空白', () => {
  const r = chooseStrategy({ waitMs: 400, skeletonTotal: 600, contentTotal: 300 });
  assert.equal(r.strategy, 'blank');
  assert.equal(r.reason, 'jank_worse');
});

// ---------- 既有工具保持兼容 ----------

test('形状默认三行', () => {
  assert.equal(shape(null).rows, 3);
});
test('按真实条数给块数', () => {
  assert.equal(shape({ items: 5 }).rows, 5);
});
test('块数有上限', () => {
  assert.equal(shape({ items: 100 }).rows, 10);
});
test('超出上限时比例小于一', () => {
  assert.ok(shape({ items: 100 }).ratio < 1);
});
test('高度含间距', () => {
  assert.equal(blockHeight(20, 3, 8), 76);
});
test('单行无间距', () => {
  assert.equal(blockHeight(20, 1, 8), 20);
});
test('超过闪烁阈值（默认 250）', () => {
  assert.equal(flickerGuard(300), true);
});
test('未超阈值（默认 250）', () => {
  assert.equal(flickerGuard(100), false);
});
