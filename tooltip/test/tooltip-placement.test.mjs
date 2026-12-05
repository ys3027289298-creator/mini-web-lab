
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  place,
  directionBudgets,
  DIRECTION_ORDER,
  resolveScrollPolicy,
  contentHasInteractive,
  pointerEventsPolicy,
  replayScrollPositions,
} from '../src/tooltip.mjs';

const vp = { w: 1000, h: 800 };

test('方向尝试顺序固定为上、下、左、右', () => {
  assert.deepEqual(DIRECTION_ORDER, ['top', 'bottom', 'left', 'right']);
});

test('每个方向的可用空间等于剩余空间减提示尺寸，差值为正才算放得下', () => {
  const anchor = { x: 100, y: 200, w: 50, h: 20 };
  const tip = { w: 120, h: 40 };
  const b = directionBudgets(anchor, tip, vp, { gap: 6 });
  assert.equal(b.top.remaining, 200);
  assert.equal(b.top.available, 160);
  assert.equal(b.top.fits, true);
  assert.equal(b.bottom.remaining, 800 - 220);
  assert.equal(b.bottom.available, 540);
  assert.equal(b.left.remaining, 100);
  assert.equal(b.left.available, -20);
  assert.equal(b.left.fits, false);
  assert.equal(b.right.remaining, 1000 - 150);
  assert.equal(b.right.available, 730);
  assert.equal(b.right.fits, true);
});

test('差值恰好为零时判为放不下，继续尝试下一方向', () => {
  // 上方剩余 40，提示高 40：available = 0，不是正
  const r = place({ x: 400, y: 40, w: 100, h: 30 }, { w: 80, h: 40 }, vp);
  assert.equal(r.budgets.top.available, 0);
  assert.equal(r.budgets.top.fits, false);
  assert.equal(r.side, 'bottom');
});

test('页面底部贴边元素：上方放得下但宽提示左侧溢出，夹紧后完整留在视口内', () => {
  // 元素底边正好贴住视口底边（y=770 + h=30 = 800），且贴近左侧
  const anchor = { x: 20, y: 770, w: 60, h: 30 };
  const tip = { w: 320, h: 44 };
  const r = place(anchor, tip, vp);
  assert.equal(r.side, 'top');
  assert.equal(r.budgets.top.fits, true);
  // 居中原始 x = 20 + 30 - 160 = -110，被夹到 0
  assert.equal(r.x, 0);
  assert.ok(r.x >= 0);
  assert.ok(r.x + tip.w <= vp.w);
  assert.ok(r.y >= 0);
  assert.ok(r.y + tip.h <= vp.h);
  assert.equal(r.clamped.x, true);
});

test('顶部贴边元素上方差值为负，按顺序翻到下方', () => {
  const r = place({ x: 400, y: 0, w: 100, h: 30 }, { w: 80, h: 40 }, vp);
  assert.equal(r.side, 'bottom');
  assert.ok(r.y >= 30);
  assert.ok(r.y + 40 <= vp.h);
});

test('右侧宽提示夹紧到视口右边界', () => {
  const r = place({ x: 980, y: 400, w: 10, h: 10 }, { w: 200, h: 40 }, vp);
  assert.equal(r.x, 800);
  assert.ok(r.x + 200 <= vp.w);
});

test('容器带原点与内边距时夹紧以内容盒为准', () => {
  const bounds = { x: 100, y: 50, w: 800, h: 700 };
  const r = place({ x: 100, y: 400, w: 40, h: 20 }, { w: 200, h: 40 }, bounds, { padding: 10 });
  // 居中 x0 = 100 + 20 - 100 = 20；内容盒左界 110，夹到 110
  assert.equal(r.x, 110);
  assert.ok(r.x + 200 <= 100 + 800 - 10);
});

test('提示比容器还宽时如实标记水平溢出，坐标停在左内边界', () => {
  const r = place({ x: 400, y: 400, w: 100, h: 30 }, { w: 1200, h: 40 }, vp);
  assert.equal(r.x, 0);
  assert.equal(r.overflow.x, true);
});

test('定位纯函数：重复调用与参数顺序无关的稳定输出', () => {
  const a = { x: 123, y: 456, w: 77, h: 29 };
  const t = { w: 150, h: 52 };
  const first = place(a, t, vp);
  for (let i = 0; i < 50; i += 1) {
    assert.deepEqual(place(a, t, vp), first);
  }
});

test('滚动策略：需要边看边比时强制跟随，不允许关闭', () => {
  assert.equal(resolveScrollPolicy({ needsComparison: true, closeOnScroll: true }), 'follow');
  assert.equal(resolveScrollPolicy({ needsComparison: true }), 'follow');
  assert.equal(resolveScrollPolicy({ closeOnScroll: true }), 'close');
  assert.equal(resolveScrollPolicy({}), 'follow');
});

test('指针事件策略：纯文本展示为 none', () => {
  assert.equal(contentHasInteractive('这是一段纯说明'), false);
  assert.equal(pointerEventsPolicy('这是一段纯说明'), 'none');
  assert.equal(pointerEventsPolicy(null), 'none');
});

test('指针事件策略：内容含链接或按钮时为 auto', () => {
  const linkNode = { querySelector: (sel) => (sel.includes('a[href]') ? {} : null) };
  assert.equal(contentHasInteractive(linkNode), true);
  assert.equal(pointerEventsPolicy(linkNode), 'auto');

  const buttonDesc = { buttons: [{ label: '确认' }] };
  assert.equal(contentHasInteractive(buttonDesc), true);
  assert.equal(pointerEventsPolicy(buttonDesc), 'auto');

  const linkDesc = { links: [{ href: 'https://example.com' }] };
  assert.equal(contentHasInteractive(linkDesc), true);

  const roleButton = { querySelector: (sel) => (sel.includes('[role="button"]') ? {} : null) };
  assert.equal(contentHasInteractive(roleButton), true);

  const nested = [{ nodes: [{ text: 'x' }, { interactive: true }] }];
  assert.equal(contentHasInteractive(nested), true);
});

test('同一串滚动重放两次，位置序列逐字段相同', () => {
  const script = [
    { scrollX: 0, scrollY: 0 },
    { scrollX: 0, scrollY: 120 },
    { scrollX: 0, scrollY: 260 },
    { scrollX: 0, scrollY: 260 },
    { scrollX: 40, scrollY: 480 },
    { scrollX: 40, scrollY: 700 },
  ];
  const anchorDocument = { x: 300, y: 900, w: 120, h: 32 };
  const tip = { w: 220, h: 48 };
  const run1 = replayScrollPositions(script, { anchorDocument, tip, viewport: vp });
  const run2 = replayScrollPositions(JSON.parse(JSON.stringify(script)), { anchorDocument, tip, viewport: vp });
  assert.equal(run1.length, script.length);
  assert.deepEqual(run2, run1);
  // 滚动到锚点贴近视口底边时，方向从 top 翻成 bottom，位置随滚动连续变化
  assert.equal(run1[0].side, 'top');
  assert.ok(run1[5].y >= 0);
  assert.ok(run1[5].y + tip.h <= vp.h);
});

test('滚动重放中每一步的提示都夹在视口内', () => {
  const script = Array.from({ length: 40 }, (_, i) => ({ scrollY: i * 37, scrollX: i * 5 }));
  const anchorDocument = { x: 60, y: 1200, w: 90, h: 28 };
  const tip = { w: 260, h: 44 };
  for (const r of replayScrollPositions(script, { anchorDocument, tip, viewport: vp })) {
    assert.ok(r.x >= 0, `x=${r.x}`);
    assert.ok(r.x + tip.w <= vp.w, `x+w=${r.x + tip.w}`);
    assert.ok(r.y >= 0, `y=${r.y}`);
    assert.ok(r.y + tip.h <= vp.h, `y+h=${r.y + tip.h}`);
  }
});
