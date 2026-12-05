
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
