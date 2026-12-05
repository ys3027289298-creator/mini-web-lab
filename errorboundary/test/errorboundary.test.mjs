
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  capture, fallback, createReporter, granularity,
  backoffDelay, fingerprint, createRetryBudget,
  shouldIsolate, planBoundaries, rankStrategies, chooseStrategy, DEFAULT_STRATEGIES,
  createSession, replaySession,
  RETRY_BASE_MS, RETRY_CAP_MS, DEFAULT_MAX_RETRIES,
} from '../src/errorboundary.mjs';

test('首次失败可重试', () => {
  assert.equal(capture(new Error('x'), { boundary: 'list' }).canRetry, true);
});
test('用尽重试后致命', () => {
  assert.equal(capture(new Error('x'), { boundary: 'a', retryCount: 3 }).fatal, true);
});
test('退避随次数增长', () => {
  const a = capture(null, { retryCount: 0 }).delayMs;
  const b = capture(null, { retryCount: 2 }).delayMs;
  assert.ok(b > a);
});
test('退避有上限', () => {
  assert.ok(capture(null, { retryCount: 10, maxRetries: 20 }).delayMs <= 8000);
});
test('用尽后无延迟', () => {
  assert.equal(capture(null, { retryCount: 3 }).delayMs, null);
});
test('可重试时渲染重试', () => {
  assert.equal(fallback({ canRetry: true }).render, 'retry');
});
test('不可重试时渲染兜底', () => {
  assert.equal(fallback({ canRetry: false }).render, 'static');
});
test('兜底不暴露技术细节', () => {
  const f = fallback({ canRetry: false });
  assert.ok(!f.text.includes('Error'));
});
test('首次上报发送', () => {
  assert.equal(createReporter().report('k', 0).sent, true);
});
test('窗口内重复不发送', () => {
  let t = 0;
  const r = createReporter({ now: () => t });
  r.report('k', 0);
  assert.equal(r.report('k', 100).reason, 'duplicate');
});
test('过了窗口再发送', () => {
  const r = createReporter({ windowMs: 1000 });
  r.report('k', 0);
  assert.equal(r.report('k', 2000).sent, true);
});
test('边界按独立区块计数', () => {
  const g = granularity([{ independent: true }, { independent: false }]);
  assert.equal(g.boundaries, 1);
});
test('覆盖率', () => {
  const g = granularity([{ independent: true }, { independent: true }]);
  assert.equal(g.covered, 1);
});

// ---- 指纹：错误信息 + 出错组件 ----
test('同样的错误与组件得到同样指纹', () => {
  const a = fingerprint(new Error('boom'), 'Card');
  const b = fingerprint(new Error('boom'), 'Card');
  assert.equal(a.hash, b.hash);
});
test('不同组件的同样错误指纹不同', () => {
  const a = fingerprint(new Error('boom'), 'Card');
  const b = fingerprint(new Error('boom'), 'Sidebar');
  assert.notEqual(a.hash, b.hash);
});
test('不同错误信息的指纹不同', () => {
  assert.notEqual(
    fingerprint(new Error('a'), 'Card').hash,
    fingerprint(new Error('b'), 'Card').hash,
  );
});
test('指纹对 null 安全', () => {
  assert.ok(typeof fingerprint(null).hash === 'string');
});
test('capture 结果带上指纹', () => {
  const s = capture(new Error('x'), { boundary: 'b', componentName: 'Card' });
  assert.equal(s.fingerprint, fingerprint(new Error('x'), 'Card').hash);
});

// ---- 退避：delay = base * 2^n，封顶 ----
test('退避序列为 200/400/800', () => {
  assert.deepEqual([0, 1, 2].map((n) => backoffDelay(n)), [200, 400, 800]);
});
test('退避在封顶处截断', () => {
  assert.equal(backoffDelay(10), RETRY_CAP_MS);
});
test('退避参数可配置', () => {
  assert.equal(backoffDelay(0, { baseMs: 100, capMs: 500 }), 100);
  assert.equal(backoffDelay(4, { baseMs: 100, capMs: 500 }), 500);
});
test('默认退避参数落在常规值两成以内', () => {
  assert.ok(Math.abs(RETRY_BASE_MS - 200) / 200 <= 0.2);
  assert.ok(Math.abs(RETRY_CAP_MS - 8000) / 8000 <= 0.2);
  assert.ok(Math.abs(DEFAULT_MAX_RETRIES - 3) / 3 <= 0.2);
});

// ---- 有状态重试预算：退避 + 总次数限制 ----
test('重试按指数退避且用尽后拒绝', async () => {
  const waits = [];
  const budget = createRetryBudget({
    maxRetries: 3,
    wait: (fn, ms) => { waits.push(ms); fn(); },
  });
  const r1 = await budget.retry(async () => { throw new Error('boom'); });
  assert.equal(r1.ok, false);
  assert.equal(r1.canRetry, true);
  const r2 = await budget.retry(async () => 1);
  assert.equal(r2.ok, true);
  assert.deepEqual(waits, [200, 400]);
  assert.equal(budget.retryCount, 2);
});
test('预算用尽再重试抛错', async () => {
  const budget = createRetryBudget({
    maxRetries: 2,
    wait: (fn) => fn(),
  });
  await budget.retry(async () => { throw new Error('x'); });
  await budget.retry(async () => { throw new Error('x'); });
  assert.equal(budget.exhausted, true);
  await assert.rejects(() => budget.retry(async () => 1), /重试预算已用尽/);
});

// ---- 上报按指纹 + 时间窗去重 ----
test('不同 Error 实例但同信息同组件视为同一指纹', () => {
  const r = createReporter({ windowMs: 1000 });
  assert.equal(r.report({ error: new Error('boom'), componentName: 'Card' }, 0).sent, true);
  const second = r.report({ error: new Error('boom'), componentName: 'Card' }, 100);
  assert.equal(second.sent, false);
  assert.equal(second.reason, 'duplicate');
  assert.equal(r.size, 1);
  assert.equal(r.suppressed, 1);
});
test('窗口外同一指纹重新上报', () => {
  const r = createReporter({ windowMs: 1000 });
  r.report({ error: new Error('boom'), componentName: 'Card' }, 0);
  assert.equal(r.report({ error: new Error('boom'), componentName: 'Card' }, 1001).sent, true);
});
test('不同组件的错误分别计数', () => {
  const r = createReporter({ windowMs: 1000 });
  r.report({ error: new Error('boom'), componentName: 'Card' }, 0);
  assert.equal(r.report({ error: new Error('boom'), componentName: 'Reco' }, 0).sent, true);
  assert.equal(r.size, 2);
});

// ---- 边界粒度：独立区块下沉，控件反例 ----
test('列表卡片与侧栏推荐位各自独立降级', () => {
  const plan = planBoundaries([
    { id: 'card-1', independent: true },
    { id: 'card-2', independent: true },
    { id: 'sidebar-rec', independent: true },
  ]);
  assert.deepEqual(plan.boundaries, ['card-1', 'card-2', 'sidebar-rec']);
});
test('按钮等控件不包边界，避免错误被静默吞掉', () => {
  assert.equal(shouldIsolate({ id: 'btn', kind: 'control' }), false);
  const plan = planBoundaries([
    { id: 'card', independent: true },
    { id: 'submit-btn', kind: 'control' },
    { id: 'announcement', independent: false },
  ]);
  assert.deepEqual(plan.boundaries, ['card']);
  assert.deepEqual(plan.rejected, [
    { id: 'submit-btn', reason: 'too_fine_control' },
    { id: 'announcement', reason: 'not_independent' },
  ]);
  assert.equal(plan.covered, 1 / 3);
});

// ---- 两种处理对照：按可用性、维护成本排序 ----
test('按可用性降序再按成本升序排序', () => {
  const ranked = rankStrategies([
    { id: 'global_only', availability: 0.6, maintenanceCost: 0.1 },
    { id: 'boundary_degrade', availability: 0.95, maintenanceCost: 0.6 },
  ]);
  assert.equal(ranked[0].id, 'boundary_degrade');
});
test('可用性相同时成本低的优先', () => {
  const ranked = rankStrategies([
    { id: 'b', availability: 0.9, maintenanceCost: 0.5 },
    { id: 'a', availability: 0.9, maintenanceCost: 0.2 },
  ]);
  assert.equal(ranked[0].id, 'a');
});
test('默认策略选捕获并降级', () => {
  assert.equal(chooseStrategy(DEFAULT_STRATEGIES).id, 'boundary_degrade');
});

// ---- 会话：叙述中的完整事故链路 ----
test('同区块重复渲染只上报一次，且兄弟区块不受影响', () => {
  const session = createSession();
  const first = session.handle({
    type: 'error', boundary: 'card-1', componentName: 'Card',
    error: new Error('boom'), at: 0,
  });
  const rerender = session.handle({
    type: 'error', boundary: 'card-1', componentName: 'Card',
    error: new Error('boom'), at: 50,
  });
  assert.equal(first.reported, true);
  assert.equal(rerender.reported, false);
  assert.equal(first.status, 'degraded');
  assert.equal(first.fallback.render, 'retry');

  session.handle({
    type: 'error', boundary: 'sidebar', componentName: 'Reco',
    error: new Error('empty'), at: 100,
  });
  assert.equal(session.state['sidebar'].status, 'degraded');
  assert.equal(session.state['card-1'].status, 'degraded');
  assert.ok(!('page' in session.state)); // 没有冒到整页，没有全站白屏
});

test('重试按退避推进，用尽后转为致命兜底', () => {
  const session = createSession({ maxRetries: 3 });
  session.handle({
    type: 'error', boundary: 'card', componentName: 'Card',
    error: new Error('boom'), at: 0,
  });
  const r1 = session.handle({ type: 'retry', boundary: 'card', at: 10 });
  const r2 = session.handle({ type: 'retry', boundary: 'card', at: 20 });
  const r3 = session.handle({ type: 'retry', boundary: 'card', at: 30 });
  assert.deepEqual([r1.waitedMs, r2.waitedMs, r3.waitedMs], [200, 400, 800]);
  assert.equal(r1.retryCount, 1);
  assert.equal(r3.status, 'fatal');
  assert.equal(r3.canRetry, false);
  assert.equal(r3.fallback.render, 'static');
});

test('同一串错误重放两次得到同样的降级结果', () => {
  const events = [
    { type: 'error', boundary: 'card-1', componentName: 'Card', error: new Error('boom'), at: 0 },
    { type: 'error', boundary: 'card-1', componentName: 'Card', error: new Error('boom'), at: 50 },
    { type: 'retry', boundary: 'card-1', at: 100 },
    { type: 'error', boundary: 'sidebar', componentName: 'Reco', error: new Error('empty'), at: 200 },
    { type: 'retry', boundary: 'card-1', at: 300 },
  ];
  const a = replaySession(events);
  const b = replaySession(events);
  assert.deepEqual(a.outputs, b.outputs);
  assert.deepEqual(a.state, b.state);
  assert.equal(a.outputs[0].reported, true);
  assert.equal(a.outputs[1].reported, false);
  assert.equal(a.outputs[2].waitedMs, 200);
});
