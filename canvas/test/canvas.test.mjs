
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  toCanvas, fitScale, mergeDirty, intersects, clip,
  resolveDpr, readDpr, backingSize, applyHiDPI,
  MAX_CANVAS_AREA, MAX_EXPORT_SCALE, maxAreaScale, planExport, renderExport,
  fontsReady, withFonts, rankExportMethods, pickExportMethod,
} from '../src/canvas.mjs';

test('客户端坐标转画布坐标', () => {
  const r = toCanvas(150, 120, { left: 100, top: 100, width: 500, height: 500 });
  assert.deepEqual(r, { x: 50, y: 20 });
});
test('适配缩放取较小比', () => {
  assert.equal(fitScale(100, 100, 200, 100), 1);
});
test('非法尺寸返回 -1', () => {
  assert.equal(fitScale(0, 10, 10, 10), -1);
});

test('相交矩形合并成外接矩形', () => {
  const m = mergeDirty({ x: 0, y: 0, w: 10, h: 10 }, { x: 5, y: 5, w: 10, h: 10 });
  assert.deepEqual(m, { x: 0, y: 0, w: 15, h: 15 });
});
test('不相交也能合并', () => {
  const m = mergeDirty({ x: 0, y: 0, w: 1, h: 1 }, { x: 100, y: 100, w: 1, h: 1 });
  assert.equal(m.w, 101);
});

test('相交判定', () => {
  assert.equal(intersects({ x: 0, y: 0, w: 10, h: 10 }, { x: 5, y: 5, w: 10, h: 10 }), true);
});
test('不相交判定', () => {
  assert.equal(intersects({ x: 0, y: 0, w: 10, h: 10 }, { x: 20, y: 20, w: 5, h: 5 }), false);
});
test('边界相接不算相交', () => {
  assert.equal(intersects({ x: 0, y: 0, w: 10, h: 10 }, { x: 10, y: 0, w: 5, h: 5 }), false);
});

test('完全在画布内不裁剪', () => {
  const c = clip({ x: 10, y: 10, w: 20, h: 20 }, { w: 100, h: 100 });
  assert.deepEqual(c, { x: 10, y: 10, w: 20, h: 20 });
});
test('超出右下角被裁', () => {
  const c = clip({ x: 90, y: 90, w: 20, h: 20 }, { w: 100, h: 100 });
  assert.equal(c.w, 10);
});
test('完全在外返回 null', () => {
  assert.equal(clip({ x: 200, y: 200, w: 10, h: 10 }, { w: 100, h: 100 }), null);
});

// ---- 高清屏 ----

test('dpr 从宿主读，缺失退回 1', () => {
  assert.equal(readDpr({ devicePixelRatio: 2 }), 2);
  assert.equal(readDpr({}), 1);
});
test('dpr 非法值退回 1', () => {
  assert.equal(resolveDpr(0), 1);
  assert.equal(resolveDpr(-1), 1);
  assert.equal(resolveDpr('x'), 1);
  assert.equal(resolveDpr(NaN), 1);
});
test('dpr 小数也接受', () => {
  assert.equal(resolveDpr(1.5), 1.5);
});

test('像素尺寸 = CSS 尺寸 * dpr', () => {
  assert.deepEqual(backingSize(300, 200, 2), { width: 600, height: 400, dpr: 2 });
});
test('dpr 为 1 时像素等于 CSS', () => {
  assert.deepEqual(backingSize(300, 200, 1), { width: 300, height: 200, dpr: 1 });
});

test('只提升像素会保留 CSS 显示尺寸', () => {
  const canvas = { style: {} };
  const ctx = { setTransform() { this.called = true; } };
  const out = applyHiDPI(canvas, ctx, 300, 200, 2);
  assert.equal(canvas.width, 600);
  assert.equal(canvas.height, 400);
  assert.equal(canvas.style.width, '300px');
  assert.equal(canvas.style.height, '200px');
  assert.equal(out.width, 600);
});
test('上下文按 dpr 缩放，坐标逻辑不用改', () => {
  const calls = [];
  const ctx = { setTransform: (...a) => calls.push(a) };
  applyHiDPI({ style: {} }, ctx, 300, 200, 2);
  assert.deepEqual(calls[0], [2, 0, 0, 2, 0, 0]);
});
test('只提分辨率不缩放上下文是反例，这里保证会缩放', () => {
  // 若不 setTransform，画在 100x100 的内容会只占 200x200 画布的左上四分之一
  const ctx = { setTransform: (a, b, c, d) => { ctx.matrix = [a, b, c, d]; } };
  applyHiDPI({ style: {} }, ctx, 100, 100, 2);
  assert.deepEqual(ctx.matrix, [2, 0, 0, 2]);
});

// ---- 高清导出 ----

test('导出倍数默认 2，打印档 3 在上限内', () => {
  assert.equal(MAX_EXPORT_SCALE, 3);
  assert.ok(planExport(800, 600, { scale: 3 }).width <= 4 * 800);
});
test('倍数越大像素越多，面积按平方增长', () => {
  const a = planExport(400, 300, { scale: 2 });
  const b = planExport(400, 300, { scale: 3 });
  assert.equal(a.width * a.height, 4 * 400 * 300);
  assert.equal(b.width * b.height, 9 * 400 * 300);
  assert.ok(b.width * b.height / (a.width * a.height) === 9 / 4);
});
test('超过倍率上限被夹住', () => {
  const p = planExport(400, 300, { scale: 5 });
  assert.equal(p.scale, MAX_EXPORT_SCALE);
  assert.equal(p.clamped, true);
});
test('超过面积上限也被夹住，避免浏览器回空白', () => {
  // 4000x4000 是上限面积；4 倍会到 16000x16000 远超上限
  const p = planExport(4000, 4000, { scale: 3 });
  assert.ok(p.width * p.height <= MAX_CANVAS_AREA);
  assert.ok(p.width * p.height >= MAX_CANVAS_AREA - MAX_CANVAS_AREA / 100);
  assert.equal(p.clamped, true);
});
test('面积上限的临界倍数', () => {
  // 1024x1024 面积 1048576，上限面积是它的 16 倍，所以临界倍数 4
  assert.equal(maxAreaScale(1024, 1024), 4);
});
test('向下取整保证不越界', () => {
  const p = planExport(1000, 1000, { scale: 2, maxArea: 1_000_000 });
  assert.equal(p.width, 1000);
  assert.equal(p.height, 1000);
  assert.ok(p.width * p.height <= 1_000_000);
});
test('非法输入返回 null', () => {
  assert.equal(planExport(0, 100, { scale: 2 }), null);
  assert.equal(planExport(100, 100, { scale: 0 }), null);
});
test('同一份图表重绘两次输出尺寸一致', () => {
  const a = planExport(640, 480, { scale: 2.5 });
  const b = planExport(640, 480, { scale: 2.5 });
  assert.deepEqual(a, b);
  assert.equal(a.width, b.width);
});
test('离屏画布按目标倍数创建并缩放上下文', () => {
  const created = [];
  const transforms = [];
  const out = renderExport({
    createCanvas: (w, h) => { created.push([w, h]); return { getContext: () => ({ setTransform: (s) => transforms.push(s) }) }; },
    draw: () => {},
    cssW: 320, cssH: 240, scale: 2,
  });
  assert.deepEqual(created[0], [640, 480]);
  assert.equal(out.plan.scale, 2);
  assert.equal(transforms[0], 2);
});
test('导出重绘的代价与像素数成正比', () => {
  const one = planExport(400, 300, { scale: 1 });
  const two = planExport(400, 300, { scale: 2 });
  assert.equal(two.width * two.height / (one.width * one.height), 4);
});

// ---- 字体就绪 ----

test('有 FontFaceSet 就等 ready', async () => {
  const doc = { fonts: { ready: Promise.resolve() } };
  assert.equal(await fontsReady(doc), true);
});
test('字体加载失败也要继续导出', async () => {
  const doc = { fonts: { ready: Promise.reject(new Error('x')) } };
  assert.equal(await fontsReady(doc), false);
});
test('没有字体接口就直接画，不卡住', async () => {
  assert.equal(await fontsReady({}), true);
  assert.equal(await fontsReady(undefined), true);
});
test('withFonts 画之前先拿到就绪状态', async () => {
  let seen;
  await withFonts({ fonts: { ready: Promise.resolve() } }, (ok) => { seen = ok; });
  assert.equal(seen, true);
});

// ---- 导出方式对照 ----

test('前端画布导出先按耗时、再按清晰度排序', () => {
  const ms = [
    { name: '前端画布导出', timeMs: 40, clarity: 3 },
    { name: '服务端渲染', timeMs: 700, clarity: 3 },
  ];
  assert.deepEqual(rankExportMethods(ms), ['前端画布导出', '服务端渲染']);
});
test('耗时相同则清晰度高的先', () => {
  const ms = [
    { name: 'a', timeMs: 100, clarity: 1 },
    { name: 'b', timeMs: 100, clarity: 3 },
  ];
  assert.deepEqual(rankExportMethods(ms), ['b', 'a']);
});
test('选排序第一', () => {
  assert.equal(pickExportMethod([{ name: 'canvas', timeMs: 50, clarity: 2 }, { name: 'server', timeMs: 900, clarity: 3 }]), 'canvas');
});
test('空列表无可选', () => {
  assert.equal(pickExportMethod([]), null);
});
