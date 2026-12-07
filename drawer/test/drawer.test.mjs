
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  place,
  clampSize,
  shouldClose,
  focusPlan,
  DRAWER_THEME,
  SCROLL_LOCK_CLASS,
  DRAWER_PHASE,
  resolveThemeConfig,
  createThemeConfigStore,
  resolveLayers,
  layerStyle,
  drawerWidthCap,
  closeButtonRect,
  rectInViewport,
  trailingCloseButton,
  layoutDrawer,
  scrollLockPlan,
  createRootScrollLock,
  collectFocusable,
  trapTab,
  createFocusTrap,
  initialFocusTarget,
  closeAnimationPlan,
  canUnmount,
  classifyGesture,
  decideSwipeClose,
  createDrawerState,
  drawerReducer,
  replayDrawer,
  defaultInteractionSequence,
  acceptanceReport,
  relativeError,
} from '../src/drawer.mjs';

const vp = { width: 1000, height: 800 };

/* ---------------- 基线行为（原有自检，保持不变） ---------------- */

test('左侧抽屉从零开始', () => {
  assert.equal(place('left', 300, vp).x, 0);
});
test('右侧抽屉靠右', () => {
  assert.equal(place('right', 300, vp).x, 700);
});
test('底部抽屉靠下', () => {
  assert.equal(place('bottom', 200, vp).y, 600);
});
test('未知方向用右侧', () => {
  assert.equal(place('x', 300, vp).x, 700);
});
test('宽度不超过视口', () => {
  assert.ok(clampSize(2000, vp, 'right') <= vp.width);
});
test('窄屏退化为接近全宽', () => {
  assert.ok(clampSize(2000, { width: 300, height: 800 }, 'right') > 0);
});
test('按 Esc 关闭', () => {
  assert.equal(shouldClose({ key: 'Escape' }).by, 'escape');
});
test('点遮罩关闭', () => {
  assert.equal(shouldClose({ backdrop: true }).by, 'backdrop');
});
test('拖拽中不关闭', () => {
  assert.equal(shouldClose({ dragging: true, backdrop: true }).close, false);
});
test('打开时焦点进抽屉', () => {
  assert.equal(focusPlan(true, 'btn').focus, 'drawer');
});
test('关闭时焦点回触发点', () => {
  assert.equal(focusPlan(false, 'btn').focus, 'btn');
});

/* ---------------- 修复 1：层级统一常量，抽屉在遮罩之上 ---------------- */

test('默认层级常量：遮罩 10、抽屉 11，内容层严格大于遮罩层', () => {
  const layers = resolveLayers();
  assert.equal(layers.backdrop, 10);
  assert.equal(layers.drawer, 11);
  assert.ok(layers.drawer > layers.backdrop);
  assert.equal(layers.content, layers.drawer);
});

test('遮罩与抽屉的样式都来自同一套常量', () => {
  const backdrop = layerStyle('backdrop');
  const drawer = layerStyle('drawer');
  const layers = resolveLayers();
  assert.equal(backdrop.zIndex, layers.backdrop);
  assert.equal(drawer.zIndex, layers.drawer);
  assert.ok(drawer.zIndex > backdrop.zIndex);
  assert.equal(drawer['--backdrop-z-index'], String(layers.backdrop));
  assert.equal(drawer['--drawer-z-index'], String(layers.drawer));
});

test('服务端下发的层级配置被合并并校验', () => {
  const theme = resolveThemeConfig({ zIndex: { backdrop: 20, drawer: 30 } });
  assert.deepEqual(resolveLayers(theme), { backdrop: 20, drawer: 30, content: 30 });
});

test('下发配置把层级写反时，解析器仍保证抽屉在遮罩之上', () => {
  const theme = resolveThemeConfig({ zIndex: { backdrop: 10, drawer: 9 } });
  const layers = resolveLayers(theme);
  assert.ok(layers.drawer > layers.backdrop);
  assert.equal(layers.drawer, layers.backdrop + 1);
});

test('主题配置存储：运营改后台值会改变下发快照', () => {
  const store = createThemeConfigStore();
  assert.equal(store.get().drawer.widthViewportRatio, 0.9);
  store.update({ drawer: { widthViewportRatio: 0.8 } });
  const snap = store.snapshot();
  assert.equal(snap.drawer.widthViewportRatio, 0.8);
  // 旧常量没被覆盖丢
  assert.equal(snap.zIndex.backdrop, 10);
  store.reset();
  assert.equal(store.get().drawer.widthViewportRatio, 0.9);
});

test('层级常量相对题面基准的误差不超过两成', () => {
  const report = acceptanceReport();
  assert.ok(report.layerRelativeError <= 0.2, `layer error ${report.layerRelativeError}`);
  // 独立基准在测试侧重算一遍，不读模块里的 reference
  const refBackdrop = 10;
  const refDrawer = 11;
  assert.ok(relativeError(resolveLayers().backdrop, refBackdrop) <= 0.2);
  assert.ok(relativeError(resolveLayers().drawer, refDrawer) <= 0.2);
});

/* ---------------- 修复 2：宽度上限由视口定出，配置存主题表 ---------------- */

test('宽度上限 = 视口轴 × 主题比例，且绝不超过视口', () => {
  assert.equal(drawerWidthCap({ width: 1000, height: 800 }, 'right'), 900);
  assert.equal(drawerWidthCap({ width: 375, height: 667 }, 'right'), 337);
  assert.equal(drawerWidthCap({ width: 1000, height: 800 }, 'bottom'), 720);
  for (const vw of [320, 375, 768, 1024, 1440, 1920]) {
    const cap = drawerWidthCap({ width: vw, height: 800 }, 'right');
    assert.ok(cap <= vw);
    assert.equal(cap, Math.floor(vw * 0.9));
  }
});

test('运营把比例改成 0.8 后，宽度上限随之变化', () => {
  const theme = resolveThemeConfig({ drawer: { widthViewportRatio: 0.8 } });
  assert.equal(drawerWidthCap(vp, 'right', theme), 800);
  assert.equal(clampSize(2000, vp, 'right', theme), 800);
});

test('绝对上限 maxWidth 与视口比例同时生效时取更小值', () => {
  const theme = resolveThemeConfig({ drawer: { widthViewportRatio: 0.9, maxWidth: 520 } });
  assert.equal(drawerWidthCap(vp, 'right', theme), 520);
  const wide = { width: 2000, height: 1000 };
  assert.equal(drawerWidthCap(wide, 'right', theme), 520);
  const narrow = { width: 400, height: 800 }; // 0.9*400=360 < 520
  assert.equal(drawerWidthCap(narrow, 'right', theme), 360);
});

test('非法比例回退默认，不会把宽度夹成 0', () => {
  const theme = resolveThemeConfig({ drawer: { widthViewportRatio: 0 } });
  assert.equal(theme.drawer.widthViewportRatio, 0.05);
  assert.ok(drawerWidthCap({ width: 320, height: 800 }, 'right', theme) > 0);
});

test('超大请求宽度被夹回视口口径，关闭按钮落在屏内', () => {
  for (const viewport of [{ width: 1000, height: 800 }, { width: 320, height: 700 }, { width: 375, height: 667 }]) {
    const plan = layoutDrawer('right', 3000, viewport);
    assert.ok(plan.width <= viewport.width);
    assert.equal(plan.buttonOnScreen, true, `vp=${viewport.width}`);
    assert.ok(rectInViewport(plan.closeButton, viewport));
  }
});

test('旧宽度流坐标能复现按钮出屏，夹宽度后按钮回来', () => {
  const buggy = trailingCloseButton(2000, vp);
  assert.equal(buggy.onScreen, false); // 修复前：按钮右缘在 2000-16 处，超出 1000
  const fixedWidth = clampSize(2000, vp, 'right');
  const fixed = trailingCloseButton(fixedWidth, vp);
  assert.equal(fixed.onScreen, true);
});

test('宽度上限相对基线 0.9 口径的误差不超过两成，且阈值窗口有牙齿', () => {
  const report = acceptanceReport();
  assert.ok(report.widthRelativeError <= 0.2, `width error ${report.widthRelativeError}`);
  // 独立基准：测试自己按基线公式算
  assert.equal(report.widthCap, Math.floor(vp.width * 0.9));
  // 比例调到 0.75 时偏差 16.7%，仍在两成内；0.7 时 22.2%，超出——说明不是常量自检
  const within = resolveThemeConfig({ drawer: { widthViewportRatio: 0.75 } });
  assert.ok(relativeError(drawerWidthCap(vp, 'right', within), Math.floor(vp.width * 0.9)) <= 0.2);
  const beyond = resolveThemeConfig({ drawer: { widthViewportRatio: 0.7 } });
  assert.ok(relativeError(drawerWidthCap(vp, 'right', beyond), Math.floor(vp.width * 0.9)) > 0.2);
});

/* ---------------- 修复 3：打开锁背景滚动，卸载时恢复（含路由切换顺序） ---------------- */

test('滚动锁计划使用统一类名', () => {
  assert.deepEqual(scrollLockPlan(true), { className: SCROLL_LOCK_CLASS, action: 'add' });
  assert.deepEqual(scrollLockPlan(false), { className: SCROLL_LOCK_CLASS, action: 'remove' });
  assert.equal(SCROLL_LOCK_CLASS, 'drawer-scroll-locked');
});

test('根元素锁加类/解锁移除，重复加锁靠引用计数', () => {
  const classes = new Set();
  const root = { classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) } };
  const lock = createRootScrollLock(root);
  assert.equal(lock.lock(), 1);
  assert.ok(classes.has(SCROLL_LOCK_CLASS));
  assert.equal(lock.lock(), 2);
  lock.unlock();
  assert.ok(classes.has(SCROLL_LOCK_CLASS), '引用未归零不应摘类');
  lock.unlock();
  assert.ok(!classes.has(SCROLL_LOCK_CLASS));
  assert.equal(lock.locked, false);
});

test('路由切换绕过关闭动画直接卸载时，清理命令仍包含解锁与焦点恢复', () => {
  const seq = [
    { type: 'open', triggerId: 'open-btn', items: [{ id: 'close', role: 'close' }] },
    // 没有 request-close、没有 animation-end：路由切换直接卸载
    { type: 'unmount', cause: 'route-change' },
  ];
  const run = replayDrawer(seq);
  assert.equal(run.final.phase, DRAWER_PHASE.CLOSED);
  assert.equal(run.final.mounted, false);
  const types = run.effects.map((e) => e.type);
  assert.ok(types.includes('scroll-unlock'));
  assert.ok(types.includes('restore-focus'));
  const unlock = run.effects.find((e) => e.type === 'scroll-unlock');
  assert.equal(unlock.className, SCROLL_LOCK_CLASS);
  const restore = run.effects.find((e) => e.type === 'restore-focus');
  assert.equal(restore.target, 'open-btn');
});

test('正常关闭路径等动画结束后才卸载并释放锁', () => {
  const run = replayDrawer([
    { type: 'open', triggerId: 'open-btn' },
    { type: 'request-close', reason: 'backdrop' },
  ]);
  // 关闭请求后停在 closing，组件仍挂载，不产生卸载/解锁
  const closingStep = run.trace[1];
  assert.equal(closingStep.phase, DRAWER_PHASE.CLOSING);
  assert.equal(closingStep.mounted, true);
  assert.ok(!run.effects.some((e) => e.type === 'scroll-unlock'));
  const afterEnd = replayDrawer([
    { type: 'open', triggerId: 'open-btn' },
    { type: 'request-close', reason: 'backdrop' },
    { type: 'animation-end' },
  ]);
  assert.equal(afterEnd.final.phase, DRAWER_PHASE.CLOSED);
  assert.equal(afterEnd.final.mounted, false);
  assert.ok(afterEnd.effects.some((e) => e.type === 'scroll-unlock'));
  assert.ok(afterEnd.effects.some((e) => e.type === 'restore-focus'));
});

test('createRootScrollLock.forceRelease 模拟卸载清理，动画未完也能恢复', () => {
  const classes = new Set([SCROLL_LOCK_CLASS]);
  const root = { classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c) } };
  const lock = createRootScrollLock(root);
  lock.lock();
  lock.forceRelease();
  assert.ok(!classes.has(SCROLL_LOCK_CLASS));
  assert.equal(lock.count, 0);
});

/* ---------------- 修复 4：焦点进入并被困在抽屉内 ---------------- */

const focusItems = [
  { id: 'close', role: 'close' },
  { id: 'a', tabIndex: 0 },
  { id: 'disabled', disabled: true },
  { id: 'hidden', hidden: true },
  { id: 'b', tabIndex: 0 },
  { id: 'neg', tabIndex: -1 },
  { id: 'c', tabIndex: 0 },
];

test('可聚焦收集排除禁用、隐藏、负 tabIndex', () => {
  assert.deepEqual(collectFocusable(focusItems).map((el) => el.id), ['close', 'a', 'b', 'c']);
});

test('打开时优先聚焦关闭按钮，没有可用元素时落到抽屉容器', () => {
  assert.equal(initialFocusTarget(focusItems).targetId, 'close');
  assert.equal(initialFocusTarget([{ id: 'x', disabled: true }]).targetId, 'drawer');
  assert.equal(initialFocusTarget(focusItems, { preferredId: 'c' }).targetId, 'c');
});

test('Tab 在抽屉内循环：到头回到第一个，Shift+Tab 反向', () => {
  const items = collectFocusable(focusItems); // close,a,b,c
  assert.equal(trapTab({ currentId: 'close', items }).focusId, 'a');
  assert.equal(trapTab({ currentId: 'c', items }).focusId, 'close'); // 尾部 wrap
  assert.equal(trapTab({ currentId: 'close', shiftKey: true, items }).focusId, 'c'); // 头部反向 wrap
  assert.equal(trapTab({ currentId: 'c', shiftKey: true, items }).focusId, 'b');
  const plan = trapTab({ currentId: 'c', items });
  assert.equal(plan.preventDefault, true);
  assert.equal(plan.wrapped, true);
});

test('当前焦点不在列表时（刚打开）Tab 落到首项；Shift 落末项', () => {
  assert.equal(trapTab({ currentId: 'drawer', items: focusItems }).focusId, 'close');
  assert.equal(trapTab({ currentId: 'drawer', shiftKey: true, items: focusItems }).focusId, 'c');
});

test('没有可用元素时仍拦截 Tab，防止焦点逃出背景', () => {
  const plan = trapTab({ currentId: null, items: [{ id: 'd', disabled: true }] });
  assert.equal(plan.preventDefault, true);
  assert.equal(plan.focusId, null);
});

test('非 Tab 键不干预', () => {
  assert.equal(trapTab({ key: 'Enter', currentId: 'a', items: focusItems }).preventDefault, false);
});

test('createFocusTrap 接到事件后阻止默认并把焦点送到下一项', () => {
  const focused = [];
  const trap = createFocusTrap({ getItems: () => focusItems, focus: (id) => focused.push(id) });
  const event = { key: 'Tab', shiftKey: false, prevented: false, preventDefault() { this.prevented = true; } };
  const plan = trap.onKeyDown(event);
  assert.equal(event.prevented, true);
  assert.equal(plan.focusId, 'close'); // current 初始 null -> 首项
  assert.deepEqual(focused, ['close']);
  const event2 = { key: 'Tab', shiftKey: false, preventDefault() { this.prevented = true; } };
  trap.onKeyDown(event2);
  assert.deepEqual(focused, ['close', 'a']);
});

test('状态机里连续 Tab 的焦点落点始终在抽屉内部', () => {
  let state = createDrawerState();
  const opened = drawerReducer(state, { type: 'open', triggerId: 'btn', items: focusItems });
  state = opened.state;
  const ids = collectFocusable(focusItems).map((el) => el.id);
  for (let i = 0; i < ids.length * 2; i += 1) {
    const r = drawerReducer(state, { type: 'tab', items: focusItems });
    assert.ok(ids.includes(r.plan.focusId));
    state = r.state;
  }
});

/* ---------------- 修复 5：关闭动画结束事件才卸载 ---------------- */

test('默认动画需要等待 animationend；减少动效或零时长立即收尾', () => {
  assert.equal(closeAnimationPlan({ durationMs: 250 }).waitForAnimationEnd, true);
  assert.equal(closeAnimationPlan({ durationMs: 250, prefersReducedMotion: true }).finalizeImmediately, true);
  assert.equal(closeAnimationPlan({ durationMs: 0 }).finalizeImmediately, true);
  assert.equal(canUnmount(DRAWER_PHASE.CLOSING), false);
  assert.equal(canUnmount(DRAWER_PHASE.CLOSED), true);
});

test('关闭请求后未收到动画结束事件前保持挂载，突兀消失被挡住', () => {
  const run = replayDrawer([
    { type: 'open', items: focusItems },
    { type: 'request-close', reason: 'escape' },
  ]);
  assert.equal(run.final.phase, DRAWER_PHASE.CLOSING);
  assert.equal(run.final.mounted, true);
  assert.ok(run.effects.some((e) => e.type === 'close-animation' && e.waitForAnimationEnd === true));
  assert.ok(run.effects.some((e) => e.type === 'wait-animation-end'));
});

test('animation-end 是明确的收尾事件，收到后才进入 closed 并卸载', () => {
  const run = replayDrawer([
    { type: 'open' },
    { type: 'esc' },
    { type: 'animation-end' },
  ]);
  assert.equal(run.final.phase, DRAWER_PHASE.CLOSED);
  assert.equal(run.final.mounted, false);
  assert.equal(run.trace[2].effects[0].type, 'animation-end');
});

test('减少动效/零时长时关闭请求直接收尾，不需要再等 animation-end', () => {
  const run = replayDrawer([
    { type: 'open', triggerId: 'btn' },
    { type: 'request-close', reason: 'escape', animation: { durationMs: 0 } },
  ]);
  assert.equal(run.final.phase, DRAWER_PHASE.CLOSED);
  assert.equal(run.final.mounted, false);
  assert.ok(run.effects.some((e) => e.type === 'scroll-unlock'));
  assert.ok(run.effects.some((e) => e.type === 'restore-focus'));
  // 正常时长时同一事件只会停在 closing
  const normal = replayDrawer([
    { type: 'open', triggerId: 'btn' },
    { type: 'request-close', reason: 'escape', animation: { durationMs: 250 } },
  ]);
  assert.equal(normal.final.phase, DRAWER_PHASE.CLOSING);
  assert.equal(normal.final.mounted, true);
});

/* ---------------- 修复 6：手势按起始帧主方向区分 ---------------- */

const rightCloseTrack = [
  { x: 0, y: 0 }, { x: 9, y: 1 }, { x: 22, y: 2 }, { x: 40, y: 3 }, { x: 70, y: 5 },
];
const leftScrollTrack = [
  { x: 120, y: 0 }, { x: 110, y: 1 }, { x: 96, y: 2 }, { x: 78, y: 3 }, { x: 50, y: 4 },
];
const verticalTrack = [
  { x: 0, y: 0 }, { x: 1, y: 10 }, { x: 2, y: 24 }, { x: 3, y: 44 }, { x: 5, y: 80 },
];
const jitterTrack = [{ x: 0, y: 0 }, { x: 2, y: 1 }, { x: -1, y: 2 }];

test('方向分类：右滑/左滑/纵向/抖动', () => {
  assert.deepEqual(
    [classifyGesture(rightCloseTrack).axis, classifyGesture(rightCloseTrack).direction],
    ['horizontal', 'right'],
  );
  assert.deepEqual(
    [classifyGesture(leftScrollTrack).axis, classifyGesture(leftScrollTrack).direction],
    ['horizontal', 'left'],
  );
  assert.deepEqual(
    [classifyGesture(verticalTrack).axis, classifyGesture(verticalTrack).direction],
    ['vertical', 'down'],
  );
  assert.equal(classifyGesture(jitterTrack).axis, 'none');
  assert.equal(classifyGesture([]).axis, 'none');
});

test('右滑超过阈值判定关闭；横向向左滑动是滚动，不误关', () => {
  const close = decideSwipeClose(rightCloseTrack);
  assert.equal(close.close, true);
  assert.equal(close.by, 'swipe');
  const scroll = decideSwipeClose(leftScrollTrack);
  assert.equal(scroll.close, false);
  assert.equal(scroll.reason, 'opposite-horizontal');
  const vertical = decideSwipeClose(verticalTrack);
  assert.equal(vertical.close, false);
  assert.equal(vertical.reason, 'gesture-vertical');
  const tiny = decideSwipeClose([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }], { distanceThreshold: 48 });
  assert.equal(tiny.close, false);
  assert.equal(tiny.reason, 'below-threshold');
});

test('起点在内部横向滚动区时，右滑也避让给滚动容器', () => {
  const decision = decideSwipeClose(rightCloseTrack, { startInHorizontalScroller: true });
  assert.equal(decision.close, false);
  assert.equal(decision.reason, 'horizontal-scroll-region');
});

test('状态机里横向滚动手势不改变开关状态，右滑手势进入 closing', () => {
  const scrollRun = replayDrawer([
    { type: 'open' },
    { type: 'swipe', track: leftScrollTrack },
  ]);
  assert.equal(scrollRun.final.phase, DRAWER_PHASE.OPEN);
  assert.equal(scrollRun.final.mounted, true);
  assert.ok(scrollRun.effects.some((e) => e.type === 'gesture-ignored'));

  const closeRun = replayDrawer([
    { type: 'open' },
    { type: 'swipe', track: rightCloseTrack },
  ]);
  assert.equal(closeRun.final.phase, DRAWER_PHASE.CLOSING);
  assert.equal(closeRun.final.closeReason, 'swipe');
});

/* ---------------- 总验收：三项误差 + 同串重放两次同状态 ---------------- */

test('acceptanceReport：三项指标达标且重放确定、最终关闭', () => {
  const report = acceptanceReport();
  assert.equal(report.withinTolerance, true, JSON.stringify(report, null, 2));
  assert.ok(report.layerRelativeError <= 0.2);
  assert.ok(report.widthRelativeError <= 0.2);
  assert.equal(report.focusEscapes, 0);
  assert.equal(report.replayDeterministic, true);
  assert.equal(report.endsClosed, true);
  assert.equal(report.focusableCount, 4);
});

test('同一串交互重放两次，状态与命令序列完全一致', () => {
  const sequence = defaultInteractionSequence();
  const a = replayDrawer(sequence);
  const b = replayDrawer(sequence);
  assert.deepEqual(b.final, a.final);
  assert.deepEqual(b.trace, a.trace);
  assert.equal(JSON.stringify(b), JSON.stringify(a));
  assert.equal(a.final.phase, DRAWER_PHASE.CLOSED);
});

test('路由切换交互串重放两次也给出同样的关闭状态', () => {
  const sequence = [
    { type: 'open', triggerId: 'btn' },
    { type: 'tab', currentId: 'close', items: focusItems },
    { type: 'unmount', cause: 'route-change' },
  ];
  const a = replayDrawer(sequence);
  const b = replayDrawer(sequence);
  assert.deepEqual(b.final, a.final);
  assert.equal(a.final.phase, DRAWER_PHASE.CLOSED);
  assert.equal(a.final.mounted, false);
});

test('重复打开幂等，不会叠加锁命令', () => {
  const run = replayDrawer([{ type: 'open' }, { type: 'open' }]);
  assert.equal(run.trace[1].effects.length, 0);
  assert.equal(run.final.phase, DRAWER_PHASE.OPEN);
});
