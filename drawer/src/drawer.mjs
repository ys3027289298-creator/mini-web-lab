
// 抽屉：方向与几何、主题层级常量、宽度上限、关闭条件、
// 背景滚动锁定、焦点陷阱、关闭动画时序、手势方向判定，以及可重放的开关状态机。
//
// 这个模块只放纯逻辑与可注入的最小接口：DOM 副作用统一表现为返回值里的计划/命令，
// 真实组件把命令接到 classList、focus、事件上，node --test 可以直接逐条验证。

/* ------------------------------------------------------------------ */
/* 主题配置：层级常量与宽度上限的唯一来源                                */
/* 线上这份记录在数据库的 theme 配置表里，服务端下发；运营在后台改完，     */
/* 下一次下发的 snapshot 就带着新值。抽屉和遮罩都只消费 resolveThemeConfig */
/* 产出的同一套常量，组件里不允许再出现各自的裸数字。                      */
/* ------------------------------------------------------------------ */

export const SCROLL_LOCK_CLASS = 'drawer-scroll-locked'; // 根元素上“不可滚动”的类

export const DRAWER_PHASE = Object.freeze({
  CLOSED: 'closed', // 已卸载 / 不存在
  OPEN: 'open',     // 已打开，可交互
  CLOSING: 'closing', // 关闭动画播放中，组件仍挂载，卸载要等 animationend
});

// 服务端主题配置的默认快照（修复后的口径）。
export const DRAWER_THEME = Object.freeze({
  // 同一套层叠刻度：遮罩与抽屉共用。内容层（抽屉，关闭按钮在它内部）
  // 必须严格大于遮罩层，否则半透明遮罩会把点击截走。
  zIndex: Object.freeze({
    backdrop: 10, // 修复前遮罩就是 10
    drawer: 11,   // 修复前抽屉被写成 9，盖在遮罩下面
  }),
  drawer: Object.freeze({
    widthViewportRatio: 0.9, // 宽度上限 = 视口对应轴 × 该比例，运营可在后台改
    maxWidth: null, // 可选绝对上限（px）；null 表示只用视口比例
    closeButtonSize: 40, // 关闭按钮边长，几何核算用
    closeButtonPadding: 16, // 关闭按钮距抽屉右缘/上缘的内边距
  }),
});

function positiveInt(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function viewportRatio(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  // 运营误填 0 或负数时回退到下限，避免宽度被夹成 0、按钮彻底消失
  return Math.min(1, Math.max(0.05, n));
}

// 合并服务端下发的主题片段并做校验，返回冻结的完整配置。
export function resolveThemeConfig(serverPayload = {}) {
  const payload = serverPayload && typeof serverPayload === 'object' ? serverPayload : {};
  const z = { ...DRAWER_THEME.zIndex, ...(payload.zIndex ?? {}) };
  const d = { ...DRAWER_THEME.drawer, ...(payload.drawer ?? {}) };

  const zIndex = {
    backdrop: positiveInt(z.backdrop, DRAWER_THEME.zIndex.backdrop),
    drawer: positiveInt(z.drawer, DRAWER_THEME.zIndex.drawer),
  };
  // 兜底不变量：无论下发配置怎么写，内容层都必须在遮罩之上。
  // 这里只是把同一套常量的顺序校正，不引入第二套数字。
  if (zIndex.drawer <= zIndex.backdrop) zIndex.drawer = zIndex.backdrop + 1;

  const drawer = {
    widthViewportRatio: viewportRatio(d.widthViewportRatio, DRAWER_THEME.drawer.widthViewportRatio),
    maxWidth: d.maxWidth == null || d.maxWidth === '' ? null : positiveInt(d.maxWidth, null),
    closeButtonSize: positiveInt(d.closeButtonSize, DRAWER_THEME.drawer.closeButtonSize),
    closeButtonPadding: Math.max(0, Math.floor(Number(d.closeButtonPadding) || DRAWER_THEME.drawer.closeButtonPadding)),
  };

  return Object.freeze({ zIndex: Object.freeze(zIndex), drawer: Object.freeze(drawer) });
}

// 模拟数据库里的 theme 配置记录：后台保存走 update，服务端下发走 snapshot。
export function createThemeConfigStore(initial = DRAWER_THEME) {
  let record = resolveThemeConfig(initial);
  return {
    get() {
      return record;
    },
    // 运营在后台改配置：patch 是主题片段，校验合并后成为新记录
    update(patch = {}) {
      record = resolveThemeConfig({ ...record, ...patch });
      return record;
    },
    // 服务端下发的内容就是这份记录的可序列化快照
    snapshot() {
      return JSON.parse(JSON.stringify(record));
    },
    reset() {
      record = resolveThemeConfig(DRAWER_THEME);
      return record;
    },
  };
}

// 从同一份主题配置取层级常量。
export function resolveLayers(theme = DRAWER_THEME) {
  const cfg = theme && theme.zIndex ? theme : resolveThemeConfig(theme);
  return Object.freeze({
    backdrop: cfg.zIndex.backdrop,
    drawer: cfg.zIndex.drawer,
    // 内容层别名，式子上就是 content > backdrop
    content: cfg.zIndex.drawer,
  });
}

// 组件库样式只消费这里产出的层级，不直接写 z-index 数字。
export function layerStyle(role, theme = DRAWER_THEME) {
  const layers = resolveLayers(theme);
  const isBackdrop = role === 'backdrop' || role === 'overlay' || role === 'mask';
  return {
    zIndex: isBackdrop ? layers.backdrop : layers.drawer,
    '--drawer-z-index': String(layers.drawer),
    '--backdrop-z-index': String(layers.backdrop),
  };
}

/* ------------------------------------------------------------------ */
/* 几何与宽度上限                                                        */
/* ------------------------------------------------------------------ */

export function isHorizontalSide(side) {
  return side === 'left' || side === 'right';
}

// 方向定位：left/right 贴左右，top/bottom 贴上下；未知方向按右侧抽屉处理。
export function place(side, size, viewport) {
  const map = {
    left: { x: 0, y: 0, width: size, height: viewport.height },
    right: { x: viewport.width - size, y: 0, width: size, height: viewport.height },
    top: { x: 0, y: 0, width: viewport.width, height: size },
    bottom: { x: 0, y: viewport.height - size, width: viewport.width, height: size },
  };
  return map[side] ?? map.right;
}

// 宽度上限：由视口对应轴 × 主题配置比例定出，再受运营配置的绝对上限约束，
// 最后绝不超过视口本身。返回整数像素。
export function drawerWidthCap(viewport, side = 'right', theme = DRAWER_THEME) {
  const cfg = theme && theme.drawer ? theme : resolveThemeConfig(theme);
  const axis = isHorizontalSide(side) ? Number(viewport?.width) : Number(viewport?.height);
  if (!(axis > 0)) return 0;
  const byViewport = Math.floor(axis * cfg.drawer.widthViewportRatio);
  const absolute = cfg.drawer.maxWidth == null ? Infinity : cfg.drawer.maxWidth;
  return Math.max(0, Math.min(byViewport, Math.floor(absolute), axis));
}

// 宽度夹取：不能超过视口，窄屏时退化成接近全宽。
// 第三个参数可选主题配置；不传时沿用基线 0.9 口径，旧调用行为不变。
export function clampSize(size, viewport, side = 'right', theme = DRAWER_THEME) {
  return Math.min(size, drawerWidthCap(viewport, side, theme));
}

// 关闭按钮矩形：按钮在抽屉头部右侧，坐标全部从面板矩形推出来。
export function closeButtonRect(placement, theme = DRAWER_THEME) {
  const cfg = theme && theme.drawer ? theme : resolveThemeConfig(theme);
  const size = cfg.drawer.closeButtonSize;
  const pad = cfg.drawer.closeButtonPadding;
  return Object.freeze({
    x: placement.x + placement.width - pad - size,
    y: placement.y + pad,
    width: size,
    height: size,
  });
}

export function rectInViewport(rect, viewport) {
  return (
    rect.x >= 0 &&
    rect.y >= 0 &&
    rect.x + rect.width <= viewport.width + 1e-6 &&
    rect.y + rect.height <= viewport.height + 1e-6
  );
}

// 旧布局把抽屉宽度当成从原点展开的宽度（“从右侧滑出”只是动画方向），
// 关闭按钮贴在面板右缘：宽度超过视口相当一部分时，按钮坐标就超出视口右边界。
// 这里把那套坐标算出来，专门回归“按钮被推到屏幕外”。
export function trailingCloseButton(width, viewport, theme = DRAWER_THEME) {
  const cfg = resolveThemeConfig(theme);
  const size = cfg.drawer.closeButtonSize;
  const pad = cfg.drawer.closeButtonPadding;
  const rect = Object.freeze({ x: width - pad - size, y: pad, width: size, height: size });
  return Object.freeze({ rect, rightEdge: rect.x + rect.width, onScreen: rectInViewport(rect, viewport) });
}

// 一次完整布局核算：请求宽度 -> 主题/视口上限夹取 -> 面板几何 -> 关闭按钮是否在屏内。
export function layoutDrawer(side, requestedSize, viewport, theme = DRAWER_THEME) {
  const cfg = resolveThemeConfig(theme);
  const width = clampSize(requestedSize, viewport, side, cfg);
  const placement = place(side, width, viewport);
  const closeButton = closeButtonRect(placement, cfg);
  return Object.freeze({
    side: side ?? 'right',
    requestedSize,
    width,
    cap: drawerWidthCap(viewport, side, cfg),
    placement,
    closeButton,
    buttonOnScreen: rectInViewport(closeButton, viewport),
  });
}

/* ------------------------------------------------------------------ */
/* 关闭条件                                                            */
/* ------------------------------------------------------------------ */

// 关闭：点击遮罩、按 Esc 都该关，但拖拽结束的那一刻不该关。
export function shouldClose(event = {}) {
  if (event.dragging) return { close: false, reason: 'dragging' };
  if (event.key === 'Escape') return { close: true, by: 'escape' };
  if (event.backdrop) return { close: true, by: 'backdrop' };
  return { close: false };
}

// 焦点计划（粗粒度，保留基线 API）：打开焦点进抽屉，关闭回触发点。
export function focusPlan(open, triggerId) {
  return open ? { focus: 'drawer' } : { focus: triggerId ?? null };
}

/* ------------------------------------------------------------------ */
/* 背景滚动锁定：给根元素加不可滚动类，卸载清理时无条件移除                */
/* ------------------------------------------------------------------ */

// 纯计划：打开加类、关闭/卸载移除；类名是常量，样式表与这里共用。
export function scrollLockPlan(locked, className = SCROLL_LOCK_CLASS) {
  return Object.freeze({ className, action: locked ? 'add' : 'remove' });
}

// 可注入根元素的锁：root 只需提供 classList.add/remove/contains。
// 引用计数保证同一根上多个抽屉实例或重复打开时，不会提前把类摘掉。
export function createRootScrollLock(root, { className = SCROLL_LOCK_CLASS } = {}) {
  let count = 0;
  const classList = root?.classList;
  return {
    lock() {
      count += 1;
      classList?.add?.(className);
      return count;
    },
    unlock() {
      count = Math.max(0, count - 1);
      if (count === 0) classList?.remove?.(className);
      return count;
    },
    // 路由切换导致组件卸载时走这里：不管动画播没播完，类必须摘掉
    forceRelease() {
      count = 0;
      classList?.remove?.(className);
      return 0;
    },
    get locked() {
      return count > 0;
    },
    get count() {
      return count;
    },
  };
}

/* ------------------------------------------------------------------ */
/* 焦点陷阱：Tab 拦截默认行为，焦点只在抽屉内部可用元素间循环             */
/* ------------------------------------------------------------------ */

// 只认抽屉内部真正可 Tab 到的元素：禁用、隐藏、tabIndex<0 都排除。
export function collectFocusable(items = []) {
  return items.filter((el) => {
    if (!el || el.disabled || el.hidden || el.visible === false) return false;
    const tabIndex = el.tabIndex ?? 0;
    return typeof tabIndex === 'number' ? tabIndex >= 0 : true;
  });
}

// 拦截 Tab 的计划。key 不是 Tab 时不干预；没有可用元素时也拦住默认行为，
// 不让焦点溜到背景。currentId 不在列表里（刚打开焦点还在容器上）时落到首项。
export function trapTab({ key = 'Tab', shiftKey = false, currentId = null, items = [] } = {}) {
  if (key !== 'Tab') return Object.freeze({ preventDefault: false });
  const usable = collectFocusable(items);
  if (!usable.length) return Object.freeze({ preventDefault: true, focusId: null, reason: 'no-focusable' });
  const ids = usable.map((el) => el.id);
  const index = ids.indexOf(currentId);
  let focusId;
  let wrapped = false;
  if (index < 0) {
    focusId = shiftKey ? ids[ids.length - 1] : ids[0];
  } else {
    const next = index + (shiftKey ? -1 : 1);
    wrapped = next < 0 || next >= ids.length;
    focusId = ids[(next + ids.length) % ids.length];
  }
  return Object.freeze({ preventDefault: true, focusId, wrapped });
}

// 打开时的精确落点：显式首选 > 关闭按钮 > 第一个可用元素 > 抽屉容器本身
// （容器需要带 tabindex="-1" 才能接收程序聚焦）。
export function initialFocusTarget(items = [], { preferredId = null } = {}) {
  const usable = collectFocusable(items);
  if (preferredId && usable.some((el) => el.id === preferredId)) {
    return Object.freeze({ targetId: preferredId, mode: 'preferred' });
  }
  const close = usable.find((el) => el.role === 'close' || el.id === 'close' || el.testId === 'drawer-close');
  if (close) return Object.freeze({ targetId: close.id, mode: 'close-button' });
  if (usable.length) return Object.freeze({ targetId: usable[0].id, mode: 'first-focusable' });
  return Object.freeze({ targetId: 'drawer', mode: 'container' });
}

// 把 trapTab 接到事件上：事件只需有 key/shiftKey/preventDefault。
// focus 回调由组件提供（真实环境里调 element.focus()）。
export function createFocusTrap({ getItems = () => [], focus = () => {}, currentId = null } = {}) {
  let current = currentId;
  return {
    setCurrent(id) {
      current = id;
    },
    onKeyDown(event) {
      const plan = trapTab({
        key: event?.key,
        shiftKey: Boolean(event?.shiftKey),
        currentId: current,
        items: getItems(),
      });
      if (!plan.preventDefault) return plan;
      event?.preventDefault?.();
      if (plan.focusId != null) {
        current = plan.focusId;
        focus(plan.focusId);
      }
      return plan;
    },
    get current() {
      return current;
    },
  };
}

/* ------------------------------------------------------------------ */
/* 关闭动画时序：卸载必须等明确的 animationend 事件                       */
/* ------------------------------------------------------------------ */

// 缩减动效或时长为 0 时不需要等事件，直接收尾；否则关闭后停在 closing，
// 直到动画结束事件到达才允许卸载。
export function closeAnimationPlan({ durationMs = 250, prefersReducedMotion = false } = {}) {
  const waitForAnimationEnd = !prefersReducedMotion && durationMs > 0;
  return Object.freeze({
    durationMs: durationMs,
    prefersReducedMotion: Boolean(prefersReducedMotion),
    waitForAnimationEnd,
    finalizeImmediately: !waitForAnimationEnd,
  });
}

export function canUnmount(phase) {
  return phase === DRAWER_PHASE.CLOSED;
}

/* ------------------------------------------------------------------ */
/* 移动端手势：按起始几帧的位移主方向区分右滑关闭与横向滚动                */
/* ------------------------------------------------------------------ */

// 看轨迹开头 earlyFrames 个采样区间的净位移，比较水平/垂直主方向。
// 返回 axis（horizontal/vertical/none）与 sign 方向（right/left/down/up）。
export function classifyGesture(track = [], { earlyFrames = 3, slop = 6, axisRatio = 1.2 } = {}) {
  const points = (Array.isArray(track) ? track : []).filter(
    (p) => p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)),
  ).map((p) => ({ x: Number(p.x), y: Number(p.y) }));
  if (points.length < 2) return Object.freeze({ axis: 'none', direction: null, dx: 0, dy: 0 });

  const endIndex = Math.min(points.length - 1, Math.max(1, earlyFrames));
  const dx = points[endIndex].x - points[0].x;
  const dy = points[endIndex].y - points[0].y;
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);

  if (Math.max(ax, ay) < slop) {
    return Object.freeze({ axis: 'none', direction: null, dx, dy, reason: 'below-slop' });
  }
  if (ax >= ay * axisRatio) {
    return Object.freeze({ axis: 'horizontal', direction: dx > 0 ? 'right' : 'left', dx, dy });
  }
  if (ay >= ax * axisRatio) {
    return Object.freeze({ axis: 'vertical', direction: dy > 0 ? 'down' : 'up', dx, dy });
  }
  // 两个方向接近、谁也不占主导：不抢手势，交给滚动/页面默认行为
  return Object.freeze({ axis: 'ambiguous', direction: null, dx, dy });
}

// 右滑关闭的仲裁：右侧抽屉向右滑回它滑出的边缘才算关闭意图。
// 方向只看起始几帧的主方向（classifyGesture）：起始帧不是水平向右
// （含横向滚动常见的向左翻页、纵向滚动、抖动）一律不关闭；
// 关闭距离阈值看整条轨迹的总位移。起点在内部横向滚动区时再显式避让。
export function decideSwipeClose(track, options = {}) {
  const gesture = classifyGesture(track, options);
  const closeDirection = options.closeDirection ?? 'right';
  const distanceThreshold = options.distanceThreshold ?? 48;
  const points = (Array.isArray(track) ? track : []).filter((p) => p && Number.isFinite(Number(p.x)));
  const totalDx = points.length >= 2 ? Number(points[points.length - 1].x) - Number(points[0].x) : 0;
  const totalDistance = Math.abs(totalDx);

  if (gesture.axis !== 'horizontal') {
    return Object.freeze({ close: false, reason: `gesture-${gesture.axis}`, gesture });
  }
  if (gesture.direction !== closeDirection) {
    return Object.freeze({ close: false, reason: 'opposite-horizontal', gesture });
  }
  if (options.startInHorizontalScroller === true && options.deferToScroller !== false) {
    return Object.freeze({ close: false, reason: 'horizontal-scroll-region', gesture });
  }
  if (totalDistance < distanceThreshold) {
    return Object.freeze({ close: false, reason: 'below-threshold', gesture, distance: totalDistance });
  }
  return Object.freeze({ close: true, by: 'swipe', reason: 'swipe-right', gesture, distance: totalDistance });
}

/* ------------------------------------------------------------------ */
/* 确定性开关状态机：同一串事件重放任意次，状态与命令序列完全一致          */
/* ------------------------------------------------------------------ */

export function createDrawerState({ triggerId = null, theme = DRAWER_THEME } = {}) {
  return {
    phase: DRAWER_PHASE.CLOSED,
    mounted: false,
    triggerId: triggerId ?? null,
    closeReason: null,
    scrollLocked: false,
    focusedId: null,
    theme: resolveThemeConfig(theme),
  };
}

function cleanupEffects(state) {
  const effects = [];
  if (state.scrollLocked) effects.push({ type: 'scroll-unlock', className: SCROLL_LOCK_CLASS });
  if (state.triggerId) effects.push({ type: 'restore-focus', target: state.triggerId });
  return effects;
}

function beginClose(state, reason, extraEffects = [], animationOptions = {}) {
  const anim = closeAnimationPlan(animationOptions);
  const next = { ...state, phase: DRAWER_PHASE.CLOSING, closeReason: reason };
  const effects = [
    { type: 'close-animation', ...anim },
    { type: 'wait-animation-end' },
    ...extraEffects,
  ];
  // 减少动效/零时长时没有动画可等：直接走动画结束的收尾路径
  if (anim.finalizeImmediately) {
    return finishClose(next);
  }
  return { state: next, effects };
}

function finishClose(state) {
  // 入参是 closing 状态：滚动锁在整个打开/动画期间一直持有，
  // 所以清理命令按它生成，再把最终状态标记为已释放。
  const effects = [
    { type: 'animation-end' },
    { type: 'unmount' },
    ...cleanupEffects(state),
  ];
  const next = { ...state, phase: DRAWER_PHASE.CLOSED, mounted: false, scrollLocked: false };
  return { state: next, effects };
}

// 纯 reducer：输入当前状态与一个交互事件，输出新状态和给宿主的命令。
// 不碰 DOM、不读时间、不随机，因此重放确定性由构造保证。
export function drawerReducer(state, event = {}) {
  switch (event.type) {
    case 'open': {
      if (state.mounted || state.phase !== DRAWER_PHASE.CLOSED) {
        return { state, effects: [] }; // 重复打开幂等
      }
      const target = initialFocusTarget(event.items ?? [], { preferredId: event.preferredId ?? null });
      const next = {
        ...state,
        phase: DRAWER_PHASE.OPEN,
        mounted: true,
        triggerId: event.triggerId ?? state.triggerId,
        closeReason: null,
        scrollLocked: true,
        focusedId: target.targetId,
      };
      return {
        state: next,
        effects: [
          { type: 'scroll-lock', className: SCROLL_LOCK_CLASS },
          { type: 'focus', targetId: target.targetId, mode: target.mode },
        ],
      };
    }

    case 'request-close': {
      if (state.phase !== DRAWER_PHASE.OPEN) return { state, effects: [] };
      return beginClose(state, event.reason ?? 'manual', event.effects ?? [], event.animation ?? {});
    }

    case 'esc': {
      const decision = shouldClose({ key: 'Escape' });
      if (!decision.close || state.phase !== DRAWER_PHASE.OPEN) return { state, effects: [] };
      return beginClose(state, decision.by);
    }

    case 'backdrop': {
      const decision = shouldClose({ backdrop: true });
      if (!decision.close || state.phase !== DRAWER_PHASE.OPEN) return { state, effects: [] };
      return beginClose(state, decision.by);
    }

    case 'swipe': {
      const decision = decideSwipeClose(event.track ?? [], event.gestureOptions ?? {});
      if (!decision.close || state.phase !== DRAWER_PHASE.OPEN) {
        return { state, effects: [{ type: 'gesture-ignored', reason: decision.reason }] };
      }
      return beginClose(state, 'swipe', [{ type: 'swipe-accepted', reason: decision.reason }]);
    }

    case 'tab': {
      if (state.phase !== DRAWER_PHASE.OPEN) return { state, effects: [] };
      const plan = trapTab({
        key: event.key ?? 'Tab',
        shiftKey: Boolean(event.shiftKey),
        currentId: event.currentId ?? state.focusedId,
        items: event.items ?? [],
      });
      if (!plan.preventDefault) return { state, effects: [] };
      const next = { ...state, focusedId: plan.focusId ?? state.focusedId };
      return {
        state: next,
        effects: [{ type: 'prevent-default', key: 'Tab' }, { type: 'focus', targetId: plan.focusId }],
        plan,
      };
    }

    // 动画结束的明确事件：正常关闭路径在这里才卸载并释放副作用
    case 'animation-end': {
      if (state.phase !== DRAWER_PHASE.CLOSING) return { state, effects: [] };
      return finishClose(state);
    }

    // 路由切换 / 父级强制卸载：时机在组件卸载清理上，不等动画事件。
    // 锁类移除与焦点恢复必须在这条路径同样执行，否则根元素永远带着不可滚动类。
    case 'unmount': {
      if (!state.mounted && state.phase === DRAWER_PHASE.CLOSED) return { state, effects: [] };
      const effects = [
        { type: 'unmount', cause: event.cause ?? 'unmount' },
        ...cleanupEffects(state),
      ];
      const next = { ...state, phase: DRAWER_PHASE.CLOSED, mounted: false, scrollLocked: false };
      return { state: next, effects };
    }

    default:
      return { state, effects: [] };
  }
}

// 按顺序重放一串事件，返回最终状态、每步阶段与全部命令。
export function replayDrawer(events = [], options = {}) {
  let state = options.initial ?? createDrawerState(options.stateOptions ?? {});
  const trace = [];
  const effects = [];
  events.forEach((event, index) => {
    const result = drawerReducer(state, event);
    state = result.state;
    trace.push({
      index,
      type: event.type,
      phase: state.phase,
      mounted: state.mounted,
      effects: result.effects,
    });
    effects.push(...result.effects);
  });
  return Object.freeze({ final: state, trace, effects });
}

/* ------------------------------------------------------------------ */
/* 验收核算：层级常量、宽度上限、焦点陷落三项的独立基准误差，以及重放确定性 */
/* ------------------------------------------------------------------ */

export function relativeError(actual, reference) {
  const a = Number(actual);
  const r = Number(reference);
  if (!Number.isFinite(a) || !Number.isFinite(r)) return 1;
  if (r === 0) return a === 0 ? 0 : 1;
  return Math.abs(a - r) / Math.abs(r);
}

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

// 一组固定的抽屉内可用元素（含禁用/隐藏项，验证它们被排除）。
export const DEFAULT_FOCUS_ITEMS = Object.freeze([
  { id: 'drawer-close', role: 'close' },
  { id: 'name-input', tabIndex: 0 },
  { id: 'disabled-save', disabled: true },
  { id: 'hidden-note', hidden: true },
  { id: 'link-more', tabIndex: 0 },
  { id: 'tabindex-minus', tabIndex: -1 },
  { id: 'confirm-btn', tabIndex: 0 },
]);

// 一条覆盖六种修复的标准交互串：打开 -> 两次 Tab -> 右滑关闭 -> 动画结束。
export function defaultInteractionSequence() {
  return [
    { type: 'open', triggerId: 'open-drawer-btn', items: DEFAULT_FOCUS_ITEMS },
    { type: 'tab', currentId: 'drawer-close', items: DEFAULT_FOCUS_ITEMS },
    { type: 'tab', shiftKey: true, currentId: 'name-input', items: DEFAULT_FOCUS_ITEMS },
    {
      type: 'swipe',
      track: [
        { x: 0, y: 0 }, { x: 10, y: 1 }, { x: 24, y: 2 }, { x: 48, y: 3 }, { x: 90, y: 4 },
      ],
    },
    { type: 'animation-end' },
  ];
}

// 独立核算验收指标。基准写在这里而不是从被测常量回读：
// 层级基准取题面锚点（遮罩 10）与同一刻度相邻内容层（11）；
// 宽度基准取基线 clampSize 的视口 0.9 口径。误差阈值两成（0.2）。
export function acceptanceReport(options = {}) {
  const viewport = options.viewport ?? { width: 1000, height: 800 };
  const theme = resolveThemeConfig(options.theme ?? DRAWER_THEME);

  const layers = resolveLayers(theme);
  const layerReference = { backdrop: 10, drawer: 11 };
  const layerRelativeError = Math.max(
    relativeError(layers.backdrop, layerReference.backdrop),
    relativeError(layers.drawer, layerReference.drawer),
  );

  const widthCap = drawerWidthCap(viewport, 'right', theme);
  const widthReference = Math.floor(viewport.width * 0.9);
  const widthRelativeError = relativeError(widthCap, widthReference);

  // 焦点：在可用元素上连续 Tab 两圈多，记录落点，任何落到列表外都算陷落。
  const items = collectFocusable(options.focusItems ?? DEFAULT_FOCUS_ITEMS);
  const ids = items.map((el) => el.id);
  let currentId = ids[0] ?? null;
  const focusCycle = [];
  let focusEscapes = 0;
  for (let i = 0; i < ids.length * 2 + 2; i += 1) {
    const plan = trapTab({ currentId, items });
    focusCycle.push(plan.focusId);
    if (plan.focusId == null || !ids.includes(plan.focusId)) focusEscapes += 1;
    currentId = plan.focusId;
  }

  const sequence = options.events ?? defaultInteractionSequence();
  const first = replayDrawer(sequence);
  const second = replayDrawer(sequence);
  const replayDeterministic = JSON.stringify(first) === JSON.stringify(second);
  const endsClosed = first.final.phase === DRAWER_PHASE.CLOSED && second.final.phase === DRAWER_PHASE.CLOSED;

  return Object.freeze({
    layers,
    layerReference,
    layerRelativeError: round4(layerRelativeError),
    widthCap,
    widthReference,
    widthRelativeError: round4(widthRelativeError),
    focusableCount: ids.length,
    focusCycle,
    focusEscapes,
    replayDeterministic,
    endsClosed,
    tolerance: 0.2,
    withinTolerance:
      layerRelativeError <= 0.2 &&
      widthRelativeError <= 0.2 &&
      focusEscapes === 0 &&
      replayDeterministic &&
      endsClosed,
  });
}
