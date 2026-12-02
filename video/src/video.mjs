
// 视频播放：缓冲策略、码率选择、播放速率、续播位置
export function pickBitrate(bandwidthKbps, ladder) {
  const ok = ladder.filter((r) => r.kbps <= bandwidthKbps * 0.8).sort((a, b) => b.kbps - a.kbps);
  return ok[0] ?? ladder.sort((a, b) => a.kbps - b.kbps)[0] ?? null;
}

// 缓冲：低水位开始加载、高水位停止，避免频繁切换
export function bufferAction({ bufferedSec, currentSec, low = 5, high = 20 }) {
  const ahead = bufferedSec - currentSec;
  if (ahead <= low) return 'load';
  if (ahead >= high) return 'idle';
  return 'hold';
}

// 续播：记住上次位置，接近结尾就当看完，从头播
export function resumeAt(lastSec, duration, { tailSec = 5 } = {}) {
  if (!(duration > 0)) return 0;
  if (lastSec >= duration - tailSec) return 0;
  return Math.max(0, lastSec);
}

// 播放速率适配：倍速会改变音频采样率，超出范围要变调补偿
export function rateSupported(rate, { min = 0.5, max = 2 } = {}) {
  return rate >= min && rate <= max;
}

// ---- 错误分类：可恢复退避重试，不可恢复才重置到零 ----

// 致命错误：内容不存在、解不了码、DRM 失败——重试无意义，直接重置
const FATAL_CODES = new Set(['decode', 'src_not_supported', 'drm']);
const FATAL_STATUS = new Set([404, 410]);

export function classifyError(err) {
  if (!err || typeof err !== 'object') return 'fatal';
  if (FATAL_CODES.has(err.code)) return 'fatal';
  if (FATAL_STATUS.has(err.status)) return 'fatal';
  // 其余都可恢复：网络抖动、超时、5xx、403（签名过期，续签后再试）
  return 'recoverable';
}

// 退避：base * 2^n 封顶 cap。不加随机抖动——同一段播放重放两次要给出同样结果
export function backoffMs(retry, { base = 500, cap = 8000 } = {}) {
  return Math.min(cap, base * 2 ** retry);
}

// 重置条件：致命错误立即重置；可恢复错误重试 maxRetries 次用尽后才重置
export function errorAction(err, { retries = 0, maxRetries = 3, base, cap } = {}) {
  if (classifyError(err) === 'fatal') return { action: 'reset' };
  if (retries >= maxRetries) return { action: 'reset' };
  return { action: 'retry', delayMs: backoffMs(retries, { base, cap }) };
}

// ---- 签名续签 ----

// 续签提前量 = (有效期 − 单次请求耗时) × 安全系数
export function renewLeadSec(validitySec, requestSec, safety = 0.5) {
  return Math.max(0, (validitySec - requestSec) * safety);
}

// 有效期取舍：长则少续签但泄漏风险大，短则安全但请求频繁。
// 按分片播放时长定：至少覆盖 cover 个分片
export function minValiditySec(segmentSec, cover = 3) {
  return segmentSec * cover;
}

// 每次请求前检查，而不是只靠定时器——后台标签页里定时器被浏览器节流，续签会晚
export function needsRenew(nowSec, expiresAtSec, leadSec) {
  return nowSec + leadSec >= expiresAtSec;
}

// 续签次数：首次签发后每隔 (有效期 − 提前量) 续一次。
// 纯函数，不含随机与时间依赖，同一段播放重放两次结果相同
export function renewalCount(durationSec, validitySec, leadSec) {
  const interval = validitySec - leadSec;
  if (!(interval > 0)) return Infinity; // 提前量吃掉整个有效期，配置无效
  if (!(durationSec > 0)) return 0;
  return Math.max(0, Math.ceil(durationSec / interval) - 1);
}

// 两种地址策略对照：每分片单独签名 vs 整列表一个签名。
// 各算续签次数与失效影响面，两项归一化等权求和取小者
export function compareSigning({ segments, segmentSec, validitySec, requestSec, safety = 0.5 }) {
  const lead = renewLeadSec(validitySec, requestSec, safety);
  const durationSec = segments * segmentSec;
  const playlist = { renewals: renewalCount(durationSec, validitySec, lead), blastRadius: segments };
  const perSegment = { renewals: segments, blastRadius: 1 };
  const score = (c) =>
    0.5 * (c.renewals / Math.max(playlist.renewals, perSegment.renewals)) +
    0.5 * (c.blastRadius / segments);
  const pick = score(playlist) <= score(perSegment) ? 'playlist' : 'perSegment';
  return { playlist, perSegment, pick };
}

// ---- CDN 缓存键 ----

// 缓存键必须包含签名参数：否则续签后的新地址打到同一节点仍命中旧缓存。
// 查询参数排序后拼接，同一地址键恒定
export function cacheKey(path, query = {}) {
  const qs = Object.keys(query)
    .sort()
    .map((k) => `${k}=${query[k]}`)
    .join('&');
  return qs ? `${path}?${qs}` : path;
}

// 整体表现：用户看到「从头播」的概率 ≈ 签名过期概率 × 播放器错误处理概率。
// 单处都是小概率，乘起来被放大到肉眼可见
export function restartRisk(pExpire, pMishandle) {
  return pExpire * pMishandle;
}
