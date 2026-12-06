// 轮播：索引 / 滑动 / 自动播放 / 懒加载 / 合成层动画 / 可见性 / 低端降级 / 统一销毁
//
// 不变式：destroy() 之后，定时器、事件监听、图片引用、动画帧全部归零。
// 约定：配置（完整 items 列表）来自服务端，任何一项不合法就整份拒绝，
// 不允许“能用的先用着”，否则残配置会在运行时才暴露。

export const LOW_MEMORY_TIER = 2; // deviceMemory <= 2GiB 视为低端
export const MAX_IMAGE_PIXELS = 2_000_000; // 单张图解码后的像素上限

const mod = (n, m) => ((n % m) + m) % m;
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

// ---------- 纯函数 ----------

// 低端降级：判断依据只有设备内存等级，自动轮播关掉，只留手动切换
export function decideDegrade(device = {}) {
  const memoryTier = device.memoryTier ?? device.deviceMemory ?? 4;
  const lowMemory = Number.isFinite(memoryTier) ? memoryTier <= LOW_MEMORY_TIER : false;
  return {
    autoPlay: !lowMemory,
    reason: lowMemory ? 'low_memory' : null,
    memoryTier,
  };
}

// 懒加载窗口：当前 + 相邻；半径随滑动速度增大，慢滑只留相邻两张
export function adjacentRange(index, total, velocity = 0, { baseRadius = 1, maxRadius = 3, velocityPerRadius = 800 } = {}) {
  if (!Number.isFinite(total) || total <= 0) return [];
  if (!Number.isFinite(index)) return [];
  const v = Math.abs(Number.isFinite(velocity) ? velocity : 0);
  const extra = Math.floor(v / velocityPerRadius);
  const radius = Math.max(0, Math.min(maxRadius, baseRadius + extra, total - 1));
  const center = mod(Math.round(index), total);
  const out = [center];
  for (let d = 1; d <= radius; d++) {
    const a = mod(center + d, total);
    const b = mod(center - d, total);
    if (!out.includes(a)) out.push(a);
    if (!out.includes(b)) out.push(b);
  }
  return out;
}

// 图片请求计划：按显示尺寸与 dpr 选档，服务端给 widths 时取够用的最小档
// items[i].src 可选 `{width}` 占位；没有 widths 就原样使用服务端地址
export function planImage(item, { displayWidth = 0, dpr = 1, maxPixels = MAX_IMAGE_PIXELS } = {}) {
  const ratio = clamp(Number.isFinite(dpr) ? dpr : 1, 1, 2);
  const need = Math.max(1, Math.ceil((Number.isFinite(displayWidth) ? displayWidth : 0) * ratio));
  const cap = Math.max(1, Math.floor(Math.sqrt(maxPixels)));
  const target = Math.min(need, cap);
  if (!Array.isArray(item.widths) || !item.widths.length) {
    return { src: item.src, width: target };
  }
  const sorted = [...item.widths].sort((a, b) => a - b);
  const chosen = sorted.find((w) => w >= target) ?? sorted[sorted.length - 1];
  return { src: item.src.replace('{width}', String(chosen)), width: chosen };
}

// 索引夹住；loop 时循环
export function step(current, total, delta, { loop = true } = {}) {
  if (total <= 0) return 0;
  let n = current + delta;
  if (loop) return ((n % total) + total) % total;
  return Math.max(0, Math.min(total - 1, n));
}

// 滑动：位移超过阈值才算切换，否则回弹
export function swipe(dx, { threshold = 50, total = 3, current = 0, loop = true } = {}) {
  if (!Number.isFinite(dx)) return { index: current, changed: false, reason: 'invalid' };
  if (Math.abs(dx) < threshold) return { index: current, changed: false, reason: 'below_threshold' };
  return { index: step(current, total, dx < 0 ? 1 : -1, { loop }), changed: true };
}

// 自动播放：用户操作之后要暂停一段时间，否则刚切过去就被自动翻走
export function autoplayState(action, { pauseMs = 5000, now = () => Date.now(), lastActionAt = 0 } = {}) {
  if (action === 'user') return { paused: true, until: now() + pauseMs };
  if (action === 'tick') return { paused: now() < lastActionAt + pauseMs };
  return { paused: false };
}

// 预加载（保留旧接口）：只算出窗口，真正的加载由 mountCarousel 懒执行
export function preload(target, total, { radius = 1 } = {}) {
  return adjacentRange(target, total, 0, { baseRadius: radius, maxRadius: radius });
}

// ---------- 配置校验 ----------

function validateItems(items) {
  if (!Array.isArray(items)) throw new TypeError('items must be an array');
  items.forEach((item, i) => {
    if (!item || typeof item !== 'object') throw new TypeError(`items[${i}] must be an object`);
    if (typeof item.src !== 'string' || !item.src) throw new TypeError(`items[${i}].src must be a non-empty string`);
    if (item.widths !== undefined) {
      if (!Array.isArray(item.widths) || !item.widths.length) throw new TypeError(`items[${i}].widths must be a non-empty array`);
      if (!item.widths.every((w) => Number.isFinite(w) && w > 0)) throw new TypeError(`items[${i}].widths must be positive numbers`);
      if (!item.src.includes('{width}')) throw new TypeError(`items[${i}].src must contain {width} when widths is set`);
    }
  });
}

function numberOption(name, value, fallback, { min = -Infinity, integer = false } = {}) {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value < min || (integer && !Number.isInteger(value))) {
    throw new TypeError(`${name} out of range`);
  }
  return value;
}

function readHidden(source) {
  if (!source) return false;
  if (typeof source.isHidden === 'function') return !!source.isHidden();
  if (typeof source.hidden === 'boolean') return source.hidden;
  if (typeof source.visibilityState === 'string') return source.visibilityState === 'hidden';
  return false;
}

function defaultScheduler(timers) {
  if (typeof globalThis.requestAnimationFrame === 'function') {
    return {
      request: (cb) => globalThis.requestAnimationFrame(cb),
      cancel: (h) => { if (typeof globalThis.cancelAnimationFrame === 'function') globalThis.cancelAnimationFrame(h); },
    };
  }
  // 没有 rAF 时退化为定时器；仍然只写 transform，不读布局
  return { request: (cb) => timers.setTimeout(cb, 16), cancel: (h) => timers.clearTimeout(h) };
}

// ---------- 挂载 ----------

export function mountCarousel(host, options = {}) {
  if (host === null || host === undefined) throw new TypeError('host is required');
  if (!options || typeof options !== 'object') throw new TypeError('options must be an object');

  // 1) 整份配置先校验，失败不留任何副作用
  const items = options.items;
  validateItems(items);

  const total = items.length;
  const width = numberOption('width', options.width, 320, { min: Number.MIN_VALUE });
  const height = numberOption('height', options.height, width * 0.5625, { min: Number.MIN_VALUE });
  const dpr = numberOption('dpr', options.dpr, 1, { min: Number.MIN_VALUE });
  const maxImagePixels = numberOption('maxImagePixels', options.maxImagePixels, MAX_IMAGE_PIXELS, { min: 1 });
  const autoIntervalMs = numberOption('autoIntervalMs', options.autoIntervalMs, 3000, { min: 1 });
  const pauseAfterUserMs = numberOption('pauseAfterUserMs', options.pauseAfterUserMs, 5000, { min: 0 });
  const threshold = numberOption('threshold', options.threshold, 50, { min: 0 });
  const baseRadius = numberOption('baseRadius', options.baseRadius, 1, { min: 0, integer: true });
  const maxRadius = numberOption('maxRadius', options.maxRadius, 3, { min: 0, integer: true });
  const velocityPerRadius = numberOption('velocityPerRadius', options.velocityPerRadius, 800, { min: 1 });
  const animationDurationMs = numberOption('animationDurationMs', options.animationDurationMs, 240, { min: 0 });
  const startIndex = numberOption('startIndex', options.startIndex, 0, { min: 0, integer: true });
  if (maxRadius < baseRadius) throw new TypeError('maxRadius must be >= baseRadius');

  const loop = options.loop !== false;
  const animateEnabled = options.animate !== false;
  const prefersReducedMotion = options.prefersReducedMotion === true;

  const now = options.now ?? (() => Date.now());
  if (typeof now !== 'function') throw new TypeError('now must be a function');

  const timers = options.timers ?? globalThis;
  for (const m of ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout']) {
    if (typeof timers[m] !== 'function') throw new TypeError(`timers.${m} is required`);
  }

  const scheduler = options.scheduler ?? defaultScheduler(timers);
  if (typeof scheduler.request !== 'function') throw new TypeError('scheduler.request is required');
  if (typeof scheduler.cancel !== 'function') throw new TypeError('scheduler.cancel is required');

  const visibility = options.visibility !== undefined ? options.visibility : (globalThis.document ?? null);
  const gestureTarget = options.gestureTarget !== undefined ? options.gestureTarget : host;
  const gesture = options.gesture !== false;

  const digestOf = options.digest ?? ((item) => item.src);
  if (typeof digestOf !== 'function') throw new TypeError('digest must be a function');

  const makeImage = options.createImage ?? (({ key, plan }) => ({
    key,
    src: plan.src,
    width: plan.width,
    released: false,
    release() { this.src = null; this.released = true; },
  }));
  if (typeof makeImage !== 'function') throw new TypeError('createImage must be a function');

  const renderTransform = options.renderTransform ?? ((value) => {
    if (host.style) host.style.transform = value;
  });

  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  const deviceInfo = {
    ...(nav && nav.deviceMemory ? { memoryTier: nav.deviceMemory } : {}),
    ...(options.device ?? {}),
  };
  const decision = decideDegrade(deviceInfo);

  // 2) 运行时对象
  const state = {
    destroyed: false,
    autoPlay: decision.autoPlay,
    degradeReason: decision.reason,
    index: 0,
    hidden: readHidden(visibility),
  };
  const imageRefs = new Map(); // key -> 图片对象（唯一长期持有它的地方）
  const loadedDigest = new Map(); // key -> 加载时的摘要，用于判断是否复用
  const children = [];
  const listeners = [];
  let autoTimerId = null;
  let resumeTimerId = null;
  let userPauseUntil = -Infinity;
  let frameHandle = null;
  let framePending = false;
  let animation = null; // { fromX, toX, startAt, duration }，只存数值
  let trackX = 0;
  let dragging = false;
  let dragStartX = 0;
  let dragStartT = 0;

  const normalise = (n) => {
    if (total <= 0) return 0;
    const v = Math.round(n);
    return loop ? mod(v, total) : clamp(v, 0, total - 1);
  };

  // ---- 图片：先释放窗口外，再加载窗口内；任何时刻只由 imageRefs 持有 ----
  function releaseImage(key) {
    const ref = imageRefs.get(key);
    if (ref) {
      try { ref.release?.(); } catch { /* 释放失败不影响继续清理 */ }
      const i = children.indexOf(ref);
      if (i >= 0) children.splice(i, 1);
    }
    imageRefs.delete(key);
    loadedDigest.delete(key);
  }

  function createImageRef(key, item) {
    const plan = planImage(item, { displayWidth: width, dpr, maxPixels: maxImagePixels });
    const ref = makeImage({ key, item, plan, index: key });
    imageRefs.set(key, ref);
    loadedDigest.set(key, digestOf(item));
    children.push(ref);
  }

  function ensureLoaded(velocity = 0) {
    if (total <= 0) return;
    const keep = adjacentRange(state.index, total, velocity, { baseRadius, maxRadius, velocityPerRadius });
    const keepSet = new Set(keep);
    for (const key of [...imageRefs.keys()]) {
      if (!keepSet.has(key)) releaseImage(key);
    }
    for (const key of keep) {
      const item = items[key];
      const digest = digestOf(item);
      if (imageRefs.has(key)) {
        if (loadedDigest.get(key) === digest) continue; // 同一图源，复用
        releaseImage(key); // 摘要变了，旧对象先销毁再重建
      }
      createImageRef(key, item);
    }
  }

  function releaseAllImages() {
    for (const key of [...imageRefs.keys()]) releaseImage(key);
    children.length = 0;
  }

  // ---- 动画：只写 transform，永不读布局 ----
  function paint(x) {
    trackX = x;
    renderTransform(`translate3d(${x}px, 0px, 0px)`);
  }

  function cancelFrame() {
    if (frameHandle !== null && typeof scheduler.cancel === 'function') scheduler.cancel(frameHandle);
    frameHandle = null;
    framePending = false;
  }

  function requestFrame() {
    if (state.destroyed || framePending || state.hidden) return;
    framePending = true;
    frameHandle = scheduler.request(onFrame);
  }

  function onFrame() {
    framePending = false;
    frameHandle = null;
    if (state.destroyed || state.hidden || !animation) return;
    const a = animation;
    const progress = a.duration <= 0 ? 1 : clamp((now() - a.startAt) / a.duration, 0, 1);
    const eased = progress * (2 - progress); // easeOut
    paint(a.fromX + (a.toX - a.fromX) * eased);
    if (progress >= 1) animation = null;
    else requestFrame();
  }

  function animateTo(fromX, toX, animate = animateEnabled) {
    cancelFrame(); // 先销毁旧动画再创建
    animation = null;
    if (state.destroyed || !animate || prefersReducedMotion || animationDurationMs <= 0 || fromX === toX) {
      paint(toX);
      return;
    }
    animation = { fromX, toX, startAt: now(), duration: animationDurationMs };
    requestFrame(); // 隐藏时不排帧，可见时再恢复
  }

  // ---- 定时器：任何时候最多一个自动播放定时器或一个暂停恢复定时器 ----
  function clearAuto() {
    if (autoTimerId !== null) {
      timers.clearInterval(autoTimerId);
      autoTimerId = null;
    }
  }

  function clearResume() {
    if (resumeTimerId !== null) {
      timers.clearTimeout(resumeTimerId);
      resumeTimerId = null;
    }
  }

  function shouldAutoPlay() {
    return state.autoPlay && !state.hidden && total > 0;
  }

  // 统一的“先销毁再创建”入口：所有启停都走这里，避免重复定时器
  function syncAuto() {
    if (state.destroyed) return;
    clearAuto();
    clearResume();
    if (!shouldAutoPlay()) return;
    const wait = userPauseUntil - now();
    if (wait > 0) {
      resumeTimerId = timers.setTimeout(() => {
        resumeTimerId = null;
        syncAuto();
      }, wait);
    } else {
      autoTimerId = timers.setInterval(tick, autoIntervalMs);
    }
  }

  function userInteracted() {
    if (!state.autoPlay) return;
    userPauseUntil = now() + pauseAfterUserMs;
    syncAuto();
  }

  // ---- 切换：索引先更新，懒加载窗口随之更换，然后只做合成层动画 ----
  function travelTo(target, velocity = 0, animate = animateEnabled) {
    const next = normalise(target);
    const fromX = trackX;
    if (next !== state.index) {
      state.index = next;
      ensureLoaded(velocity);
    }
    animateTo(fromX, -next * width, animate);
    return next;
  }

  function tick() {
    if (state.destroyed || total <= 0) return;
    travelTo(step(state.index, total, 1, { loop }));
  }

  function manualStep(delta, { userAction = true } = {}) {
    if (state.destroyed || total <= 0) return state.index;
    if (userAction) userInteracted();
    return travelTo(step(state.index, total, delta, { loop }));
  }

  function commitSwipe(dx, velocity = 0) {
    if (state.destroyed || total <= 0 || !Number.isFinite(dx)) {
      return { index: state.index, changed: false, reason: 'invalid' };
    }
    userInteracted();
    const result = swipe(dx, { threshold, total, current: state.index, loop });
    const fromX = trackX;
    if (!result.changed) {
      animateTo(fromX, -state.index * width);
      return result;
    }
    state.index = result.index;
    ensureLoaded(Number.isFinite(velocity) ? velocity : 0);
    animateTo(fromX, -result.index * width);
    return result;
  }

  // ---- 事件监听：全部登记，destroy 时逐条摘除 ----
  function attach(target, type, handler) {
    if (!target) return;
    if (typeof target.addEventListener === 'function') {
      target.addEventListener(type, handler);
      listeners.push(() => target.removeEventListener?.(type, handler));
    } else if (typeof target.addListener === 'function') {
      target.addListener(handler);
      listeners.push(() => target.removeListener?.(handler));
    } else if (typeof target.on === 'function') {
      target.on(type, handler);
      listeners.push(() => target.off?.(type, handler));
    }
  }

  function onPointerDown(e) {
    if (state.destroyed || total <= 0) return;
    dragStartX = Number.isFinite(e?.clientX) ? e.clientX : 0;
    dragStartT = now();
    dragging = true;
  }

  function onPointerMove(e) {
    if (!dragging || state.destroyed) return;
    const dx = (Number.isFinite(e?.clientX) ? e.clientX : 0) - dragStartX;
    paint(-state.index * width + dx); // 只改 transform
  }

  function onPointerUp(e) {
    if (!dragging || state.destroyed) return;
    dragging = false;
    const dx = (Number.isFinite(e?.clientX) ? e.clientX : 0) - dragStartX;
    const dt = Math.max(1, now() - dragStartT);
    commitSwipe(dx, (dx / dt) * 1000);
  }

  function onPointerCancel() {
    if (!dragging) return;
    dragging = false;
    animateTo(trackX, -state.index * width);
  }

  const onVisibilityChange = () => {
    if (state.destroyed) return;
    state.hidden = readHidden(visibility);
    if (state.hidden) {
      clearAuto();
      clearResume();
      cancelFrame();
    } else {
      syncAuto();
      if (animation) requestFrame();
    }
  };

  function detachListeners() {
    for (const off of listeners) {
      try { off(); } catch { /* ignore */ }
    }
    listeners.length = 0;
  }

  // 3) 初始化
  state.index = normalise(startIndex);
  if (host.style) host.style.willChange = 'transform';
  paint(-state.index * width);
  ensureLoaded();

  if (gesture && gestureTarget) {
    attach(gestureTarget, 'pointerdown', onPointerDown);
    attach(gestureTarget, 'pointermove', onPointerMove);
    attach(gestureTarget, 'pointerup', onPointerUp);
    attach(gestureTarget, 'pointercancel', onPointerCancel);
  }
  attach(visibility, 'visibilitychange', onVisibilityChange);
  syncAuto();

  // 4) 唯一销毁入口：定时器、监听、图片、帧，全部清空
  function destroy() {
    if (state.destroyed) return live();
    state.destroyed = true;
    clearAuto();
    clearResume();
    cancelFrame();
    animation = null;
    dragging = false;
    detachListeners();
    releaseAllImages();
    if (host.style) {
      host.style.transform = '';
      host.style.willChange = 'auto';
    }
    return live();
  }

  function live() {
    return {
      timers: (autoTimerId !== null ? 1 : 0) + (resumeTimerId !== null ? 1 : 0),
      listeners: listeners.length,
      images: imageRefs.size,
      frames: framePending ? 1 : 0,
    };
  }

  return {
    get index() { return state.index; },
    get autoPlay() { return state.autoPlay; },
    get degradeReason() { return state.degradeReason; },
    get destroyed() { return state.destroyed; },
    get children() { return children; },
    images() { return [...imageRefs.values()]; },
    live,
    next() { return manualStep(1); },
    prev() { return manualStep(-1); },
    goTo(n, { animate = animateEnabled } = {}) {
      if (state.destroyed || total <= 0) return state.index;
      userInteracted();
      return travelTo(n, 0, animate);
    },
    swipe(dx, velocity = 0) { return commitSwipe(dx, velocity); },
    refresh() {
      if (state.destroyed) return live();
      ensureLoaded();
      return [...imageRefs.values()];
    },
    destroy,
  };
}
