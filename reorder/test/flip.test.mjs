
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeFlips,
  frameTransform,
  flipKeyframes,
  FlipPlayer,
  easeOutCubic,
} from '../src/flip.mjs';

test('computeFlips：纵向位移算出反向补偿', () => {
  const first = { a: { x: 10, y: 0, width: 40, height: 20 } };
  const last = { a: { x: 10, y: 120, width: 40, height: 20 } };
  const flips = computeFlips(first, last);
  assert.equal(flips.size, 1);
  const f = flips.get('a');
  assert.equal(f.tx, 0);
  assert.equal(f.ty, -120); // 初始上移 120px，使视觉位置回到变更前
  assert.equal(f.sx, 1);
  assert.equal(f.sy, 1);
});

test('computeFlips：无位移、新增项、缺失矩形都被跳过', () => {
  const flips = computeFlips(
    { a: { x: 0, y: 0, width: 10, height: 10 }, b: { x: 0, y: 0, width: 10, height: 10 } },
    { a: { x: 0, y: 0, width: 10, height: 10 }, c: { x: 0, y: 50, width: 10, height: 10 } },
  );
  assert.equal(flips.size, 0); // c 是新增（first 没有），走 enter 动画而非 FLIP
});

test('computeFlips：尺寸变化给出缩放比', () => {
  const flips = computeFlips(
    { a: { x: 0, y: 0, width: 200, height: 40 } },
    { a: { x: 0, y: 0, width: 100, height: 20 } },
  );
  const f = flips.get('a');
  assert.equal(f.sx, 2);
  assert.equal(f.sy, 2);
});

test('computeFlips 接受 Map 矩形表', () => {
  const flips = computeFlips(
    new Map([['a', { x: 0, y: 0, width: 1, height: 1 }]]),
    new Map([['a', { x: 0, y: 30, width: 1, height: 1 }]]),
  );
  assert.equal(flips.get('a').ty, -30);
});

test('frameTransform：p=0 是全补偿（旧位置），p=1 归位', () => {
  const f = { id: 'a', tx: 0, ty: -120, sx: 1, sy: 1 };
  const atStart = frameTransform(f, 0, (t) => t);
  assert.ok(Math.abs(atStart.ty + 120) < 1e-9);
  assert.match(atStart.transform, /translate3d\(0\.000px, -120\.000px, 0\)/);
  const atEnd = frameTransform(f, 1, (t) => t);
  assert.equal(atEnd.ty, 0);
  assert.match(atEnd.transform, /scale\(1\.0000, 1\.0000\)/);
});

test('frameTransform：线性中点走一半；默认 easeOut 中点已大部分归位', () => {
  const f = { id: 'a', tx: 100, ty: 0, sx: 1, sy: 1 };
  const linearMid = frameTransform(f, 0.5, (t) => t);
  assert.ok(Math.abs(linearMid.tx - 50) < 1e-9);
  const easedMid = frameTransform(f, 0.5, easeOutCubic);
  // easeOutCubic(0.5) = 0.875 -> 剩余补偿 100*(1-0.875) = 12.5
  assert.ok(Math.abs(easedMid.tx - 12.5) < 1e-9);
});

test('frameTransform：进度越界被夹', () => {
  const f = { id: 'a', tx: 10, ty: 10, sx: 1, sy: 1 };
  assert.equal(frameTransform(f, 2, (t) => t).tx, 0);
  assert.equal(frameTransform(f, -1, (t) => t).tx, 10);
});

test('flipKeyframes 首帧是反向补偿、末帧是 none', () => {
  const kf = flipKeyframes({ id: 'a', tx: 20, ty: -40, sx: 1.5, sy: 1.5 });
  assert.match(kf[0].transform, /translate\(20px, -40px\) scale\(1\.5, 1\.5\)/);
  assert.equal(kf[1].transform, 'translate(0px, 0px) scale(1, 1)');
});

test('FlipPlayer：手动推进时间轴，帧值连续到终态', () => {
  const flips = new Map([['a', { id: 'a', tx: 0, ty: -120, sx: 1, sy: 1 }]]);
  const calls = [];
  const player = new FlipPlayer(flips, {
    duration: 200,
    ease: (t) => t,
    render: (id, frame) => calls.push({ id, ty: frame.ty }),
  });
  player.start(0);
  assert.equal(calls.length, 1);
  assert.ok(Math.abs(calls[0].ty + 120) < 1e-9); // 起点 = 旧视觉位置

  assert.equal(player.tick(100), 0.5);
  assert.ok(Math.abs(calls.at(-1).ty + 60) < 1e-9);

  const p = player.tick(200);
  assert.equal(p, 1);
  assert.equal(player.finished, true);
  assert.equal(calls.at(-1).ty, 0); // 终点归位 = 新布局位置
  assert.equal(calls.length, 3);
});

test('FlipPlayer：减少动效时直接渲染终态', () => {
  const calls = [];
  const player = new FlipPlayer(
    new Map([['a', { id: 'a', tx: 0, ty: -120, sx: 1, sy: 1 }]]),
    { duration: 240, reducedMotion: true, render: (id, frame) => calls.push(frame.ty) },
  );
  player.start(0);
  assert.equal(player.finished, true);
  assert.deepEqual(calls, [0]);
});

test('FlipPlayer：零时长直接完成', () => {
  const player = new FlipPlayer(new Map(), { duration: 0, render: () => {} });
  player.start(100);
  assert.equal(player.finished, true);
  assert.equal(player.tick(200), 1);
});

test('FlipPlayer：cancel 后 tick 不再渲染', () => {
  const calls = [];
  const player = new FlipPlayer(
    new Map([['a', { id: 'a', tx: 0, ty: -10, sx: 1, sy: 1 }]]),
    { duration: 1000, ease: (t) => t, render: (id, f) => calls.push(f.ty) },
  );
  player.start(0);
  player.cancel();
  player.tick(500);
  assert.equal(player.cancelled, true);
  assert.equal(calls.length, 1); // 只有 start 的首帧
});
