
// 图片优化：格式选择、尺寸裁剪、占位、懒加载阈值
export function chooseFormat({ supportsAvif, supportsWebp, isPhoto }) {
  if (supportsAvif && isPhoto) return 'avif';
  if (supportsWebp) return 'webp';
  return 'jpeg';
}

// 按显示尺寸取 2 倍以内的档，避免下采样浪费
export function pickSize(displayWidth, dpr, available) {
  const need = Math.ceil(displayWidth * Math.min(dpr, 2));
  const sorted = [...available].sort((a, b) => a - b);
  return sorted.find((w) => w >= need) ?? sorted[sorted.length - 1] ?? null;
}

// 占位：按主色生成，避免布局跳动还要给宽高比
export function placeholder({ width, height, color = '#ddd' }) {
  return { ratio: height / width, color, style: `background:${color};aspect-ratio:${width}/${height}` };
}

// 懒加载：距离视口多远开始加载，由网速与首屏时间定出
export function shouldLoad(distance, { margin = 300 } = {}) {
  return distance <= margin;
}

// 体积估算：格式压缩比不同，用基准图换算
export function estimateBytes(originalBytes, format) {
  const ratio = { avif: 0.35, webp: 0.5, jpeg: 0.7 }[format];
  if (!ratio) return -1;
  return Math.round(originalBytes * ratio);
}
