#!/usr/bin/env node
// 抽屉修复的最小调用示例与冒烟检查：node drawer/demo.mjs
// 依次演示层级常量、宽度上限与按钮几何、滚动锁、焦点陷阱、手势判定、
// 动画闸门与交互重放；任一验收不变量不满足时以非零码退出。
import {
  DRAWER_THEME,
  SCROLL_LOCK_CLASS,
  resolveThemeConfig,
  resolveLayers,
  layerStyle,
  layoutDrawer,
  createRootScrollLock,
  createFocusTrap,
  classifyGesture,
  decideSwipeClose,
  replayDrawer,
  defaultInteractionSequence,
  acceptanceReport,
} from './src/drawer.mjs';

const line = (label, value) => console.log(`${label}: ${typeof value === 'string' ? value : JSON.stringify(value)}`);

console.log('== 1. 层级常量（同一套主题配置，抽屉在遮罩之上）==');
const layers = resolveLayers();
line('layers', layers);
line('backdrop style', layerStyle('backdrop'));
line('drawer style', layerStyle('drawer'));
if (!(layers.drawer > layers.backdrop)) throw new Error('层级不变量被破坏');

console.log('\n== 2. 宽度上限（视口定上限，比例存主题配置，运营可改）==');
for (const [name, viewport, requested] of [
  ['桌面 1000', { width: 1000, height: 800 }, 2000],
  ['手机 375', { width: 375, height: 667 }, 1200],
  ['窄屏 320', { width: 320, height: 700 }, 3000],
]) {
  const plan = layoutDrawer('right', requested, viewport);
  line(name, { cap: plan.cap, width: plan.width, buttonOnScreen: plan.buttonOnScreen, closeButton: plan.closeButton });
  if (!plan.buttonOnScreen) throw new Error(`${name} 关闭按钮不在屏内`);
}
const opsTheme = resolveThemeConfig({ drawer: { widthViewportRatio: 0.8 } });
line('运营把比例改成 0.8 后，1000 视口上限', layoutDrawer('right', 2000, { width: 1000, height: 800 }, opsTheme).cap);

console.log('\n== 3. 背景滚动锁定（根元素类，卸载清理移除）==');
const classes = new Set();
const root = { classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c) } };
const scrollLock = createRootScrollLock(root);
scrollLock.lock();
line('加锁后根元素类', [...classes]);
scrollLock.forceRelease(); // 路由切换走卸载清理，不等关闭动画
line('卸载清理后根元素类', [...classes]);
if (classes.has(SCROLL_LOCK_CLASS)) throw new Error('滚动锁类未恢复');

console.log('\n== 4. 焦点陷阱（Tab 只在抽屉内循环）==');
const items = [
  { id: 'drawer-close', role: 'close' },
  { id: 'name-input', tabIndex: 0 },
  { id: 'disabled-save', disabled: true },
  { id: 'link-more', tabIndex: 0 },
  { id: 'confirm-btn', tabIndex: 0 },
];
const focused = [];
const trap = createFocusTrap({ getItems: () => items, focus: (id) => focused.push(id) });
for (const key of ['Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Shift+Tab']) {
  trap.onKeyDown({ key: key === 'Shift+Tab' ? 'Tab' : key, shiftKey: key === 'Shift+Tab', preventDefault() {} });
}
line('焦点落点序列', focused);

console.log('\n== 5. 手势方向判定（起始几帧主方向）==');
const tracks = {
  '右滑关闭': [{ x: 0, y: 0 }, { x: 10, y: 1 }, { x: 24, y: 2 }, { x: 48, y: 3 }, { x: 90, y: 4 }],
  '横向滚动(向左)': [{ x: 120, y: 0 }, { x: 110, y: 1 }, { x: 96, y: 2 }, { x: 78, y: 3 }, { x: 50, y: 4 }],
  '纵向滚动': [{ x: 0, y: 0 }, { x: 1, y: 10 }, { x: 2, y: 24 }, { x: 3, y: 44 }, { x: 5, y: 80 }],
};
for (const [name, track] of Object.entries(tracks)) {
  line(name, { gesture: classifyGesture(track), decision: decideSwipeClose(track) });
}

console.log('\n== 6. 动画闸门与交互重放确定性 ==');
const sequence = defaultInteractionSequence();
const runA = replayDrawer(sequence);
const runB = replayDrawer(sequence);
line('首次重放最终状态', { phase: runA.final.phase, mounted: runA.final.mounted, closeReason: runA.final.closeReason });
line('两次重放完全一致', JSON.stringify(runA) === JSON.stringify(runB));

console.log('\n== 7. 验收报告（两成误差阈值 + 确定性）==');
const report = acceptanceReport();
console.log(JSON.stringify(report, null, 2));
if (!report.withinTolerance) {
  console.error('验收未通过');
  process.exitCode = 1;
} else {
  console.log('验收通过：层级/宽度误差 ≤ 20%，焦点零逃逸，重放状态一致。默认主题：', DRAWER_THEME);
}
