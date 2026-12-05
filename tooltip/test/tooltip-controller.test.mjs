
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTooltipController, replayScrollPositions } from '../src/tooltip.mjs';

// 最小假 DOM：只实现控制器实际用到的元素表面，不引入任何测试框架依赖
class FakeElement {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.style = {};
    this.attributes = {};
    this.children = [];
    this.listeners = {};
    this.parentNode = null;
    this.nodeType = 1;
    this.id = '';
    this.className = '';
    this._text = '';
    this._html = '';
    this.rect = null;
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name === 'id') this.id = String(value);
    if (name === 'class') this.className = String(value);
  }
  getAttribute(name) {
    return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null;
  }
  removeAttribute(name) {
    delete this.attributes[name];
  }
  appendChild(child) {
    this.children.push(child);
    child.parentNode = this;
    return child;
  }
  remove() {
    if (this.parentNode) {
      const list = this.parentNode.children;
      const i = list.indexOf(this);
      if (i >= 0) list.splice(i, 1);
      this.parentNode = null;
    }
  }
  addEventListener(type, fn) {
    (this.listeners[type] ??= []).push(fn);
  }
  removeEventListener(type, fn) {
    const list = this.listeners[type];
    if (!list) return;
    const i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  }
  dispatch(type, ...args) {
    for (const fn of [...(this.listeners[type] ?? [])]) fn(...args);
  }
  set textContent(value) {
    this._text = String(value);
    this.children = [];
  }
  get textContent() {
    return this._text;
  }
  set innerHTML(value) {
    this._html = String(value);
  }
  get innerHTML() {
    return this._html;
  }
  querySelector(selector) {
    // 仅用于验证控制器对渲染后内容的交互检测
    if (/<a\b[^>]*\bhref=/.test(this._html) || /<button\b/.test(this._html)
      || selector.includes('a[href]') && this._html.includes('href')) {
      return { tagName: 'A' };
    }
    return null;
  }
  getBoundingClientRect() {
    return this.rect ?? { x: 0, y: 0, width: 0, height: 0 };
  }
}

function createHarness({ scrollW = 1000, scrollH = 800 } = {}) {
  const doc = { body: new FakeElement('body'), createElement: (tag) => new FakeElement(tag) };
  const win = {
    innerWidth: scrollW,
    innerHeight: scrollH,
    scrollX: 0,
    scrollY: 0,
    listeners: {},
    addEventListener(type, fn) {
      (this.listeners[type] ??= []).push(fn);
    },
    removeEventListener(type, fn) {
      const list = this.listeners[type];
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    },
    dispatch(type) {
      for (const fn of [...(this.listeners[type] ?? [])]) fn();
    },
  };
  const frames = [];
  const timers = [];
  let frameSeq = 0;
  let timerSeq = 0;
  let clock = 0;
  const env = {
    doc,
    win,
    now: () => clock,
    setTimeout: (fn) => {
      const id = ++timerSeq;
      timers.push({ id, fn });
      return id;
    },
    clearTimeout: (id) => {
      const i = timers.findIndex((t) => t.id === id);
      if (i >= 0) timers.splice(i, 1);
    },
    requestFrame: (cb) => {
      const id = ++frameSeq;
      frames.push({ id, cb });
      return id;
    },
    cancelFrame: (id) => {
      const i = frames.findIndex((f) => f.id === id);
      if (i >= 0) frames.splice(i, 1);
    },
  };
  return {
    doc, win, env, frames, timers,
    setClock: (t) => { clock = t; },
    flushFrames() {
      while (frames.length) frames.shift().cb();
    },
    runTimers() {
      while (timers.length) timers.shift().fn();
    },
  };
}

const DOC_ANCHOR = { x: 20, y: 760, w: 60, h: 30 };
const TIP_SIZE = { w: 320, h: 44 };
const SCRIPT = [
  { scrollX: 0, scrollY: 0 },
  { scrollX: 0, scrollY: 150 },
  { scrollX: 0, scrollY: 300 },
  { scrollX: 30, scrollY: 520 },
  { scrollX: 30, scrollY: 760 },
];

function runScrollReplay() {
  const h = createHarness();
  const target = new FakeElement('button');
  const syncRect = () => {
    target.rect = {
      x: DOC_ANCHOR.x - h.win.scrollX,
      y: DOC_ANCHOR.y - h.win.scrollY,
      width: DOC_ANCHOR.w,
      height: DOC_ANCHOR.h,
    };
  };
  syncRect();
  const controller = createTooltipController(h.env, target, '底部元素的说明文字', { showDelay: 0 });
  controller.tip.rect = { x: 0, y: 0, width: TIP_SIZE.w, height: TIP_SIZE.h };
  controller.show();

  const recorded = [];
  for (const step of SCRIPT) {
    h.win.scrollX = step.scrollX;
    h.win.scrollY = step.scrollY;
    syncRect();
    h.win.dispatch('scroll');
    h.flushFrames();
    recorded.push({
      left: Number.parseFloat(controller.tip.style.left),
      top: Number.parseFloat(controller.tip.style.top),
      side: controller.tip.attributes['data-side'],
    });
  }
  controller.destroy();
  return { recorded, bodyChildren: h.doc.body.children.length, scrollListeners: h.win.listeners.scroll?.length ?? 0, aria: target.getAttribute('aria-describedby') };
}

test('纯展示提示默认 pointer-events: none，根层挂载且带 tooltip 角色', () => {
  const h = createHarness();
  const target = new FakeElement('span');
  const c = createTooltipController(h.env, target, '纯展示内容', {});
  assert.equal(c.policy, 'none');
  assert.equal(c.tip.style.pointerEvents, 'none');
  assert.equal(c.tip.getAttribute('data-interactive'), 'false');
  assert.equal(c.tip.getAttribute('role'), 'tooltip');
  assert.equal(c.tip.style.position, 'absolute');
  assert.equal(c.layer.style.pointerEvents, 'none');
  assert.equal(target.getAttribute('aria-describedby'), c.tip.id);
  assert.equal(h.doc.body.children.length, 1);
  assert.equal(h.doc.body.children[0], c.layer);
  c.destroy();
  assert.equal(h.doc.body.children.length, 0);
  assert.equal(target.getAttribute('aria-describedby'), null);
});

test('内容节点含链接时 pointer-events: auto，提示可交互', () => {
  const h = createHarness();
  const target = new FakeElement('span');
  const linkContent = { nodeType: 1, querySelector: (sel) => (sel.includes('a[href]') ? { tagName: 'A' } : null) };
  const c = createTooltipController(h.env, target, linkContent, {});
  assert.equal(c.policy, 'auto');
  assert.equal(c.tip.style.pointerEvents, 'auto');
  assert.equal(c.tip.getAttribute('data-interactive'), 'true');
  c.destroy();
});

test('html 字符串里的按钮在渲染后被检测为可交互', () => {
  const h = createHarness();
  const target = new FakeElement('span');
  const c = createTooltipController(h.env, target, { html: '<button type="button">知道了</button>' }, {});
  assert.equal(c.policy, 'auto');
  assert.equal(c.tip.style.pointerEvents, 'auto');
  c.destroy();
});

test('滚动重放两次，控制器写出的文档坐标位置完全一致，且与纯函数预言机相符', () => {
  const run1 = runScrollReplay();
  const run2 = runScrollReplay();
  assert.deepEqual(run2.recorded, run1.recorded);

  const oracle = replayScrollPositions(SCRIPT, {
    anchorDocument: DOC_ANCHOR,
    tip: TIP_SIZE,
    viewport: { w: 1000, h: 800 },
  }).map((p, i) => ({
    left: p.x + SCRIPT[i].scrollX,
    top: p.y + SCRIPT[i].scrollY,
    side: p.side,
  }));
  assert.deepEqual(run1.recorded, oracle);
  // 销毁后根层移除、滚动监听与 aria 标记清理干净
  assert.equal(run1.bodyChildren, 0);
  assert.equal(run1.scrollListeners, 0);
  assert.equal(run1.aria, null);
});

test('同一帧内多次滚动事件只合并成一次重算', () => {
  const h = createHarness();
  const target = new FakeElement('button');
  target.rect = { x: 300, y: 400, width: 60, height: 30 };
  const c = createTooltipController(h.env, target, 'x', {});
  c.tip.rect = { width: 120, height: 40 };
  c.show();
  // 连续触发三次滚动，跟随器只允许一个待执行帧
  h.win.dispatch('scroll');
  h.win.dispatch('scroll');
  h.win.dispatch('scroll');
  assert.equal(h.frames.length, 1);
  h.flushFrames();
  assert.equal(h.frames.length, 0);
  // 帧回调里完成了重算并写入位置
  assert.match(c.tip.style.left, /px$/);
  assert.match(c.tip.style.top, /px$/);
  c.destroy();
});

test('closeOnScroll 策略下滚动立即关闭提示，不安排重算帧', () => {
  const h = createHarness();
  const target = new FakeElement('button');
  target.rect = { x: 300, y: 400, width: 60, height: 30 };
  const c = createTooltipController(h.env, target, 'x', { closeOnScroll: true });
  assert.equal(c.scrollPolicy, 'close');
  c.tip.rect = { width: 120, height: 40 };
  c.show();
  assert.equal(c.tip.style.display, 'block');
  h.win.dispatch('scroll');
  assert.equal(c.tip.style.display, 'none');
  assert.equal(h.frames.length, 0);
  c.destroy();
});

test('needsComparison 与 closeOnScroll 同时给出时，比较需求优先，仍跟随重算', () => {
  const h = createHarness();
  const target = new FakeElement('button');
  target.rect = { x: 300, y: 400, width: 60, height: 30 };
  const c = createTooltipController(h.env, target, '需要边看边比的数据表', {
    needsComparison: true,
    closeOnScroll: true,
  });
  assert.equal(c.scrollPolicy, 'follow');
  c.tip.rect = { width: 120, height: 40 };
  c.show();
  h.win.dispatch('scroll');
  assert.equal(h.frames.length, 1);
  h.flushFrames();
  assert.notEqual(c.tip.style.left, '');
  c.destroy();
});

test('进入延迟后才显示，离开立即隐藏并取消未触发的显示定时器', () => {
  const h = createHarness();
  const target = new FakeElement('button');
  target.rect = { x: 300, y: 400, width: 60, height: 30 };
  const c = createTooltipController(h.env, target, '延迟提示', { showDelay: 200 });
  c.tip.rect = { width: 120, height: 40 };
  c.enter();
  assert.equal(c.tip.style.display, 'none');
  assert.equal(h.timers.length, 1);
  h.setClock(200);
  h.runTimers();
  assert.equal(c.tip.style.display, 'block');

  c.enter();
  assert.equal(h.timers.length, 1);
  c.leave();
  assert.equal(c.tip.style.display, 'none');
  assert.equal(h.timers.length, 0);
  c.destroy();
});

test('缺少环境或锚点时快速报错，不静默降级', () => {
  assert.throws(() => createTooltipController(null, {}, 'x'), /document 与 window/);
  const h = createHarness();
  assert.throws(() => createTooltipController(h.env, null, 'x'), /锚点元素/);
});
