
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { capture, fallback, createReporter, granularity } from '../src/errorboundary.mjs';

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
