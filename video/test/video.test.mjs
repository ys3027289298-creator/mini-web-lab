
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  pickBitrate, bufferAction, resumeAt, rateSupported,
  classifyError, backoffMs, errorAction,
  renewLeadSec, minValiditySec, needsRenew, renewalCount, compareSigning,
  cacheKey, restartRisk,
} from '../src/video.mjs';

const ladder = [{ kbps: 500 }, { kbps: 1500 }, { kbps: 3000 }];
test('带宽足够选最高', () => {
  assert.equal(pickBitrate(5000, ladder).kbps, 3000);
});
test('带宽不足降档', () => {
  assert.equal(pickBitrate(2000, ladder).kbps, 1500);
});
test('带宽极低取最低', () => {
  assert.equal(pickBitrate(100, ladder).kbps, 500);
});
test('空阶梯返回 null', () => {
  assert.equal(pickBitrate(1000, []), null);
});

test('缓冲不足要加载', () => {
  assert.equal(bufferAction({ bufferedSec: 5, currentSec: 3 }), 'load');
});
test('缓冲充足停加载', () => {
  assert.equal(bufferAction({ bufferedSec: 30, currentSec: 3 }), 'idle');
});
test('中间保持', () => {
  assert.equal(bufferAction({ bufferedSec: 15, currentSec: 3 }), 'hold');
});

test('中途续播', () => {
  assert.equal(resumeAt(100, 600), 100);
});
test('接近结尾从头播', () => {
  assert.equal(resumeAt(598, 600), 0);
});
test('未知时长从头播', () => {
  assert.equal(resumeAt(100, 0), 0);
});

test('常用倍速支持', () => {
  assert.equal(rateSupported(1.5), true);
});
test('过快不支持', () => {
  assert.equal(rateSupported(4), false);
});

// ---- 错误分类 ----

test('网络抖动可恢复', () => {
  assert.equal(classifyError({ code: 'network' }), 'recoverable');
});
test('403 签名过期可恢复', () => {
  assert.equal(classifyError({ status: 403 }), 'recoverable');
});
test('5xx 可恢复', () => {
  assert.equal(classifyError({ status: 502 }), 'recoverable');
});
test('404 致命', () => {
  assert.equal(classifyError({ status: 404 }), 'fatal');
});
test('解码错误致命', () => {
  assert.equal(classifyError({ code: 'decode' }), 'fatal');
});

test('退避指数增长并封顶', () => {
  assert.equal(backoffMs(0), 500);
  assert.equal(backoffMs(1), 1000);
  assert.equal(backoffMs(10), 8000);
});

test('可恢复错误先重试不重置', () => {
  assert.deepEqual(errorAction({ status: 403 }, { retries: 0 }), { action: 'retry', delayMs: 500 });
});
test('重试用尽才重置', () => {
  assert.deepEqual(errorAction({ status: 403 }, { retries: 3 }), { action: 'reset' });
});
test('致命错误立即重置', () => {
  assert.deepEqual(errorAction({ status: 404 }, { retries: 0 }), { action: 'reset' });
});

// ---- 签名续签 ----

test('提前量 = (有效期 - 请求耗时) × 安全系数', () => {
  assert.equal(renewLeadSec(60, 2, 0.5), 29);
});
test('请求耗时超过有效期提前量归零', () => {
  assert.equal(renewLeadSec(2, 5, 0.5), 0);
});
test('有效期至少覆盖几个分片', () => {
  assert.equal(minValiditySec(10, 3), 30);
});
test('临期需要续签', () => {
  assert.equal(needsRenew(40, 60, 29), true);
  assert.equal(needsRenew(10, 60, 29), false);
});

test('续签次数按间隔推算', () => {
  // 600s 视频，有效期 60s，提前量 29s → 每 31s 续一次，共 19 次
  assert.equal(renewalCount(600, 60, 29), 19);
});
test('短于首个周期的播放不续签', () => {
  assert.equal(renewalCount(20, 60, 29), 0);
});
test('提前量吃掉有效期则配置无效', () => {
  assert.equal(renewalCount(600, 30, 30), Infinity);
});
test('同一段播放重放两次续签次数相同', () => {
  assert.equal(renewalCount(3600, 60, 29), renewalCount(3600, 60, 29));
});

// ---- 签名策略对照 ----

test('两种策略各算续签次数与影响面', () => {
  const r = compareSigning({ segments: 100, segmentSec: 10, validitySec: 60, requestSec: 2 });
  assert.equal(r.perSegment.renewals, 100);
  assert.equal(r.perSegment.blastRadius, 1);
  assert.equal(r.playlist.renewals, 32);
  assert.equal(r.playlist.blastRadius, 100);
  assert.ok(r.pick === 'playlist' || r.pick === 'perSegment');
});
test('策略选择确定可重放', () => {
  const args = { segments: 100, segmentSec: 10, validitySec: 60, requestSec: 2 };
  assert.deepEqual(compareSigning(args), compareSigning(args));
});

// ---- CDN 缓存键 ----

test('缓存键包含签名参数', () => {
  const a = cacheKey('/v/1/seg7.ts', { expires: '100', sig: 'aaa' });
  const b = cacheKey('/v/1/seg7.ts', { expires: '200', sig: 'bbb' });
  assert.notEqual(a, b);
});
test('参数顺序不影响键', () => {
  assert.equal(
    cacheKey('/v/1/seg7.ts', { sig: 'aaa', expires: '100' }),
    cacheKey('/v/1/seg7.ts', { expires: '100', sig: 'aaa' }),
  );
});
test('同一地址键恒定', () => {
  const q = { expires: '100', sig: 'aaa' };
  assert.equal(cacheKey('/v/1/seg7.ts', q), cacheKey('/v/1/seg7.ts', q));
});

// ---- 整体风险 ----

test('从头播概率是两概率之积', () => {
  assert.equal(restartRisk(0.1, 0.2), 0.020000000000000004);
  assert.ok(restartRisk(0.1, 0.2) < 0.1);
});
