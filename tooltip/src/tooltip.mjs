
// 提示气泡：四方向定位、指针事件策略、滚动跟随、延迟与内容截断
// 所有定位计算都是纯函数：同样的锚点、提示尺寸、容器与滚动脚本，重放任意次得到同样的位置。

export const TOOLTIP_Z_INDEX = 10000;
// 滚动重算按帧合并：一帧内的一串滚动事件只重算一次，16ms 约等于 60Hz 一帧
export const FRAME_INTERVAL_MS = 16;
// 提示里出现这些元素时，提示本身需要接收指针事件
export const INTERACTIVE_SELECTOR = [
  'a[href]',
  'button',
  '[role="button"]',
  '[role="link"]',
  'input[type="button"]',
  'input[type="submit"]',
  '[onclick]',
].join(',');

// 方向的尝试顺序：先上，上方差值不为正再下；左右两个方向不做侧翻，统一走水平夹紧
export const DIRECTION_ORDER = ['top', 'bottom', 'left', 'right'];

const clamp = (value, min, max) => (value < min ? min : value > max ? max : value);

function toFiniteNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function normalizeRect(rect = {}) {
  return {
    x: toFiniteNumber(rect.x ?? rect.left),
    y: toFiniteNumber(rect.y ?? rect.top),
    w: Math.max(0, toFiniteNumber(rect.w ?? rect.width)),
    h: Math.max(0, toFiniteNumber(rect.h ?? rect.height)),
  };
}

export function normalizeBounds(viewport = {}) {
  return {
    x: toFiniteNumber(viewport.x ?? viewport.left),
    y: toFiniteNumber(viewport.y ?? viewport.top),
    w: Math.max(0, toFiniteNumber(viewport.w ?? viewport.width)),
    h: Math.max(0, toFiniteNumber(viewport.h ?? viewport.height)),
  };
}

// 每个方向的空间账：
// 剩余空间 = 容器在该方向上、锚点之外还剩多少；可用空间 = 剩余空间 − 提示尺寸。
// 能不能放下只看 available 这个差是否为正，不看元素坐标本身。
export function directionBudgets(anchor, tip, viewport, { gap = 6 } = {}) {
  const a = normalizeRect(anchor);
  const t = normalizeRect({ w: tip?.w ?? tip?.width, h: tip?.h ?? tip?.height });
  const b = normalizeBounds(viewport);
  const right = b.x + b.w;
  const bottom = b.y + b.h;

  const rows = {
    top: {
      direction: 'top',
      axis: 'y',
      remaining: a.y - b.y,
      size: t.h,
    },
    bottom: {
      direction: 'bottom',
      axis: 'y',
      remaining: bottom - (a.y + a.h),
      size: t.h,
    },
    left: {
      direction: 'left',
      axis: 'x',
      remaining: a.x - b.x,
      size: t.w,
    },
    right: {
      direction: 'right',
      axis: 'x',
      remaining: right - (a.x + a.w),
      size: t.w,
    },
  };

  for (const row of Object.values(rows)) {
    row.gap = gap;
    row.available = row.remaining - row.size;
    // 坐标里还要留出锚点与提示之间的间距，实际占用差再减一个 gap
    row.occupiedDiff = row.available - gap;
    row.fits = row.available > 0;
  }
  return rows;
}

// 定位主入口。返回值保留旧字段 x/y/side，既有调用与自检不受影响。
export function place(anchor, tip, viewport, { gap = 6, padding = 0 } = {}) {
  const a = normalizeRect(anchor);
  const t = normalizeRect(tip);
  const b = normalizeBounds(viewport);
  const budgets = directionBudgets(a, t, b, { gap });

  // 垂直方向按顺序尝试：上 → 下。两个方向都放不下时，取余量较大的一侧做尽力摆放。
  let side;
  if (budgets.top.fits) {
    side = 'top';
  } else if (budgets.bottom.fits) {
    side = 'bottom';
  } else {
    side = budgets.top.available >= budgets.bottom.available ? 'top' : 'bottom';
  }

  const centerX = a.x + a.w / 2 - t.w / 2;
  const rawY = side === 'top' ? a.y - gap - t.h : a.y + a.h + gap;

  // 左右夹紧：居中算出的 x 夹进容器内边界，贴边元素上的宽提示也不会跑出屏幕
  const minX = b.x + padding;
  const maxX = b.x + b.w - padding - t.w;
  const minY = b.y + padding;
  const maxY = b.y + b.h - padding - t.h;

  const x = maxX >= minX ? clamp(centerX, minX, maxX) : minX;
  const y = maxY >= minY ? clamp(rawY, minY, maxY) : minY;

  const xClamped = centerX < minX || centerX > maxX;
  const yClamped = rawY < minY || rawY > maxY;

  return {
    x,
    y,
    side,
    direction: side,
    gap,
    budgets,
    clamped: { x: xClamped, y: yClamped },
    // 提示本身比容器可用宽度还宽时，夹紧也无法完整容纳，如实标记
    overflow: {
      x: t.w > b.w - padding * 2,
      y: t.h > b.h - padding * 2,
    },
  };
}

// 滚动策略的判定依据：提示信息需要边看边比时，滚动不能关闭提示，只能跟随重算；
// 不需要比较时才允许选择滚动即关闭。
export function resolveScrollPolicy({ needsComparison = false, closeOnScroll = false } = {}) {
  if (needsComparison) return 'follow';
  return closeOnScroll ? 'close' : 'follow';
}

// 判断提示内容里有没有链接或按钮。content 可以是 DOM 节点、节点数组、
// 带 querySelector 的类 DOM 对象，或显式描述 { links, buttons, interactive }。
export function contentHasInteractive(content) {
  if (content == null) return false;
  if (typeof content === 'string') return false;
  if (Array.isArray(content)) return content.some(contentHasInteractive);
  if (typeof content === 'object') {
    if (typeof content.querySelector === 'function') {
      return Boolean(content.querySelector(INTERACTIVE_SELECTOR));
    }
    if (content.interactive === true) return true;
    if (Array.isArray(content.links) && content.links.length > 0) return true;
    if (Array.isArray(content.buttons) && content.buttons.length > 0) return true;
    if (Array.isArray(content.nodes) && content.nodes.some(contentHasInteractive)) return true;
  }
  return false;
}

// 指针事件策略：纯展示的提示不接收指针事件，盖住相邻元素可点区域时点击直接穿透；
// 含链接或按钮的提示保持 auto，保证里面的控件可以点击，定位夹紧保证它不被裁出视口。
export function pointerEventsPolicy(content) {
  return contentHasInteractive(content) ? 'auto' : 'none';
}

// 滚动重放的纯函数预言机：script 是一串绝对滚动状态。
// 锚点的文档坐标固定，视口坐标等于文档坐标减去滚动量；同一串脚本重放两次，
// 每个步骤的 place 结果逐字段相同。
export function replayScrollPositions(script, { anchorDocument, tip, viewport, gap = 6, padding = 0 } = {}) {
  const docAnchor = normalizeRect(anchorDocument);
  return (Array.isArray(script) ? script : []).map((step) => {
    const scrollX = toFiniteNumber(step?.scrollX ?? step?.x);
    const scrollY = toFiniteNumber(step?.scrollY ?? step?.y);
    const anchor = {
      x: docAnchor.x - scrollX,
      y: docAnchor.y - scrollY,
      w: docAnchor.w,
      h: docAnchor.h,
    };
    return place(anchor, tip, viewport, { gap, padding });
  });
}

// 滚动跟随器：滚动事件只请求重算（按帧合并），每次重算都从最新布局重新跑 place，
// 不使用打开时缓存的坐标。scheduleFrame 由环境注入：浏览器传 requestAnimationFrame，
// 测试传手动队列，保证重放时序可控、结果确定。
export function createScrollFollower({
  measure,
  render,
  scheduleFrame,
  cancelFrame,
  scrollPolicy = 'follow',
  onClose,
} = {}) {
  let queued = false;
  let handle = 0;
  let disposed = false;

  const schedule = scheduleFrame
    ?? ((cb) => {
      cb();
      return 0;
    });

  function recompute() {
    if (disposed) return null;
    const ctx = measure();
    const position = place(ctx.anchor, ctx.tip, ctx.viewport, ctx.options ?? {});
    render?.(position, ctx);
    return position;
  }

  function requestReposition() {
    if (disposed) return;
    if (scrollPolicy === 'close') {
      onClose?.();
      return;
    }
    if (queued) return;
    queued = true;
    handle = schedule(() => {
      queued = false;
      handle = 0;
      recompute();
    });
  }

  function cancelScheduled() {
    if (!queued) return;
    if (cancelFrame && handle) cancelFrame(handle);
    queued = false;
    handle = 0;
  }

  function dispose() {
    cancelScheduled();
    disposed = true;
  }

  return { requestReposition, recomputeNow: recompute, cancelScheduled, dispose };
}

// 延迟：进入要等一会，离开要立刻，否则失焦后提示还挂着
export function createTimer({ showDelay = 200, hideDelay = 0, now = () => Date.now() } = {}) {
  let showAt = null, hideAt = null;
  return {
    enter() { showAt = now() + showDelay; hideAt = null; },
    leave() { hideAt = now() + hideDelay; showAt = null; },
    visible() {
      const t = now();
      if (hideAt !== null) return t < hideAt;
      if (showAt !== null) return t >= showAt;
      return false;
    },
    forceHide() { showAt = null; hideAt = null; },
  };
}

// 内容：太长要截断，但截断点不能切在标签中间
export function truncate(text, max) {
  const s = String(text ?? '');
  if (s.length <= max) return { text: s, truncated: false };
  return { text: s.slice(0, max) + '…', truncated: true };
}

// 浏览器环境绑定：真实页面里由 createBrowserTooltip 使用；测试可直接构造等价 env 注入。
export function browserEnv() {
  return {
    doc: globalThis.document,
    win: globalThis.window,
    now: () => Date.now(),
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (id) => globalThis.clearTimeout(id),
    requestFrame: (cb) => {
      if (typeof globalThis.requestAnimationFrame === 'function') return globalThis.requestAnimationFrame(cb);
      return globalThis.setTimeout(cb, FRAME_INTERVAL_MS);
    },
    cancelFrame: (id) => {
      if (typeof globalThis.cancelAnimationFrame === 'function') return globalThis.cancelAnimationFrame(id);
      return globalThis.clearTimeout(id);
    },
  };
}

let tooltipSequence = 0;

// DOM 控制器：把纯定位接到真实页面上。
// 挂载方式选「挂到根节点层」：提示节点放进 body 下的独立层，position:absolute，
// 坐标用 getBoundingClientRect 的视口坐标加上滚动量换算成文档坐标，
// 这样不受业务容器 overflow 裁切影响；层级用 z-index 显式抬高。
export function createTooltipController(env, target, content, options = {}) {
  if (!env || !env.doc || !env.win) {
    throw new Error('createTooltipController 需要注入 document 与 window 环境');
  }
  if (!target) throw new Error('createTooltipController 缺少锚点元素 target');
  const { doc, win } = env;

  const gap = options.gap ?? 6;
  const padding = options.padding ?? 0;
  const zIndex = options.zIndex ?? TOOLTIP_Z_INDEX;
  const showDelay = options.showDelay ?? 200;
  const hideDelay = options.hideDelay ?? 0;
  const scrollPolicy = resolveScrollPolicy({
    needsComparison: options.needsComparison === true,
    closeOnScroll: options.closeOnScroll === true,
  });

  const mountRoot = options.mount ?? doc.body;
  if (!mountRoot) throw new Error('挂载根节点不存在：document.body 不可用且未提供 options.mount');

  // 根节点层：零尺寸、不拦指针事件，只负责提供文档坐标原点与层级
  const layer = doc.createElement('div');
  layer.setAttribute('data-tooltip-layer', '');
  layer.style.position = 'absolute';
  layer.style.left = '0px';
  layer.style.top = '0px';
  layer.style.zIndex = String(zIndex);
  layer.style.pointerEvents = 'none';
  mountRoot.appendChild(layer);

  const tip = doc.createElement('div');
  tip.className = options.className ?? 'tooltip';
  tip.setAttribute('role', 'tooltip');
  const tipId = options.id ?? `mini-tooltip-${++tooltipSequence}`;
  tip.id = tipId;
  tip.style.position = 'absolute';
  tip.style.display = 'none';
  layer.appendChild(tip);

  // 内容写入：字符串按纯文本，节点直接挂载，{ html } 走 innerHTML 后再检测交互元素
  if (typeof content === 'string') {
    tip.textContent = content;
  } else if (content && typeof content === 'object' && typeof content.nodeType === 'number') {
    tip.appendChild(content);
  } else if (content && typeof content === 'object' && typeof content.html === 'string') {
    tip.innerHTML = content.html;
  } else if (content && typeof content === 'object' && typeof content.text === 'string') {
    tip.textContent = content.text;
  }

  // 指针事件策略先看内容描述，再看渲染出来的真实节点（覆盖 html 字符串里的链接按钮）
  const policy = contentHasInteractive(content) || contentHasInteractive(tip) ? 'auto' : 'none';
  tip.style.pointerEvents = policy;
  tip.setAttribute('data-pointer-events', policy);
  tip.setAttribute('data-interactive', policy === 'auto' ? 'true' : 'false');

  const ariaDescribedbySet = typeof target.setAttribute === 'function';
  if (ariaDescribedbySet) target.setAttribute('aria-describedby', tipId);

  const timer = createTimer({ showDelay, hideDelay, now: env.now ?? (() => Date.now()) });
  let showTimer = null;

  function clearShowTimer() {
    if (showTimer != null) {
      env.clearTimeout?.(showTimer);
      showTimer = null;
    }
  }

  function measure() {
    const rect = typeof target.getBoundingClientRect === 'function'
      ? target.getBoundingClientRect()
      : (target.rect ?? { x: 0, y: 0, w: 0, h: 0 });
    const tipRect = typeof tip.getBoundingClientRect === 'function' ? tip.getBoundingClientRect() : null;
    return {
      anchor: normalizeRect({
        x: rect.x ?? rect.left,
        y: rect.y ?? rect.top,
        w: rect.w ?? rect.width,
        h: rect.h ?? rect.height,
      }),
      tip: normalizeRect({
        w: tipRect?.width ?? tip.offsetWidth ?? tip.w ?? 0,
        h: tipRect?.height ?? tip.offsetHeight ?? tip.h ?? 0,
      }),
      viewport: {
        w: win.innerWidth ?? win.w ?? 1000,
        h: win.innerHeight ?? win.h ?? 800,
      },
      options: { gap, padding },
      scrollX: win.scrollX ?? win.pageXOffset ?? 0,
      scrollY: win.scrollY ?? win.pageYOffset ?? 0,
    };
  }

  function render(position, ctx) {
    // place 在视口坐标里夹紧；根层是文档原点的绝对定位，换算成文档坐标再写入
    tip.style.left = `${position.x + ctx.scrollX}px`;
    tip.style.top = `${position.y + ctx.scrollY}px`;
    tip.setAttribute('data-side', position.side);
  }

  const follower = createScrollFollower({
    measure,
    render,
    scheduleFrame: env.requestFrame ?? ((cb) => {
      const id = env.setTimeout?.(cb, FRAME_INTERVAL_MS);
      return id ?? 0;
    }),
    cancelFrame: env.cancelFrame ?? ((id) => env.clearTimeout?.(id)),
    scrollPolicy,
    onClose: () => controller.hide(),
  });

  function show() {
    tip.style.display = 'block';
    follower.recomputeNow();
    return controller;
  }

  function hide() {
    tip.style.display = 'none';
    return controller;
  }

  function enter() {
    timer.enter();
    clearShowTimer();
    showTimer = env.setTimeout(() => {
      showTimer = null;
      if (timer.visible()) show();
    }, showDelay);
  }

  function leave() {
    timer.leave();
    clearShowTimer();
    hide();
  }

  // 滚动监听用捕获阶段：窗口滚动与内部滚动容器的滚动都能收到；
  // resize 后视口尺寸变化，用同一套合并重算。
  const onScroll = () => follower.requestReposition();
  win.addEventListener?.('scroll', onScroll, true);
  win.addEventListener?.('resize', onScroll);
  target.addEventListener?.('mouseenter', enter);
  target.addEventListener?.('focus', enter);
  target.addEventListener?.('mouseleave', leave);
  target.addEventListener?.('blur', leave);
  // 可交互提示自身也要能悬停，否则鼠标从锚点移向链接的途中提示就关掉了
  tip.addEventListener?.('mouseenter', enter);
  tip.addEventListener?.('mouseleave', leave);

  const controller = {
    tip,
    layer,
    policy,
    scrollPolicy,
    show,
    hide,
    enter,
    leave,
    recompute: () => follower.recomputeNow(),
    requestReposition: () => follower.requestReposition(),
    destroy() {
      clearShowTimer();
      follower.dispose();
      win.removeEventListener?.('scroll', onScroll, true);
      win.removeEventListener?.('resize', onScroll);
      target.removeEventListener?.('mouseenter', enter);
      target.removeEventListener?.('focus', enter);
      target.removeEventListener?.('mouseleave', leave);
      target.removeEventListener?.('blur', leave);
      tip.removeEventListener?.('mouseenter', enter);
      tip.removeEventListener?.('mouseleave', leave);
      if (ariaDescribedbySet && target.removeAttribute) target.removeAttribute('aria-describedby');
      layer.remove?.();
    },
  };

  return controller;
}

// 浏览器里的一行入口：直接用全局 document/window 装配控制器。
export function createBrowserTooltip(target, content, options = {}) {
  return createTooltipController(browserEnv(), target, content, options);
}
