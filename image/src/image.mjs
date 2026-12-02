
// 图片优化：格式选择、尺寸裁剪、占位、懒加载阈值
// 所有策略函数都是纯函数：同一入参必然得到同一结果，构建可重放。

// ---- 策略常量（集中管理，结论可审计、可复算）----
export const TIER_COUNT = 3;                       // 留三档
export const TIER_RATIO_JND = 2;                   // 相邻档宽度比 2 倍才算肉眼可辨（差 <50% 不可辨）
export const MIN_DISPLAY_WIDTH = 360;              // CSS px：主流手机最小屏宽
export const MAX_DISPLAY_WIDTH = 1440;             // CSS px：桌面首屏大图最大显示宽度
export const DPR_CAP = 3;                          // 设备像素比封顶，避免给超高 dpr 屏发巨图

export const DEFAULT_RTT_MS = 100;                 // 4G 典型网络往返
export const DEFAULT_SCROLL_SPEED = 1500;          // px/s：快速滚动（保守取值，宁远勿近）
export const LAZY_MARGIN_MIN = 100;                // px：再近就会滚到才加载、白屏
export const LAZY_MARGIN_MAX = 600;                // px：再远就失去懒加载意义、白抢带宽

// 质量参数按内容类型分：照片可压低；截图/图表含人脸文字劣化明显，要高。
// 统一用归一化标尺（数值越大画质越好，范围 0-100）；
// CRF 系编码器（avif）标尺相反，由构建脚本换算，库层不泄漏编码器差异。
export const QUALITY_BY_CONTENT = {
  photo: { jpeg: 72, webp: 68, avif: 48 },
  graphic: { jpeg: 88, webp: 85, avif: 62 },
};

// 体积换算（与 estimateBytes 口径一致：webp≈jpeg 省三成，avif≈webp 再省三成）
const BYTES_RATIO = { avif: 0.35, webp: 0.5, jpeg: 0.7 };

// 既有接口：能力位协商（保留原行为，供旧调用方使用）
export function chooseFormat({ supportsAvif, supportsWebp, isPhoto }) {
  if (supportsAvif && isPhoto) return 'avif';
  if (supportsWebp) return 'webp';
  return 'jpeg';
}

// ---- 结论一：响应式尺寸档位 ----
// 档数公式：n = 1 + floor( ln(Wmax / Wmin) / ln(r) )
// r 是「相邻档宽度差肉眼可辨」的宽度比；Wmax/Wmin = 1440/360 = 4，取 r=2 时 n=3。
export function tierCountForRange(maxDisplayWidth, minDisplayWidth, ratio = TIER_RATIO_JND) {
  if (!(maxDisplayWidth >= minDisplayWidth) || minDisplayWidth <= 0 || ratio <= 1) return -1;
  return 1 + Math.floor(Math.log(maxDisplayWidth / minDisplayWidth) / Math.log(ratio));
}

// 几何级数出档：Wi = Wmin * r^i，默认得到 [360, 720, 1440]
export function sizeTiers({
  min = MIN_DISPLAY_WIDTH,
  max = MAX_DISPLAY_WIDTH,
  ratio = TIER_RATIO_JND,
  count = tierCountForRange(max, min, ratio),
} = {}) {
  if (count <= 0 || min <= 0 || ratio <= 1) return [];
  const tiers = [];
  for (let i = 0; i < count; i++) {
    const width = Math.round(min * ratio ** i);
    if (width > max || tiers[tiers.length - 1] === width) break;
    tiers.push(width);
  }
  return tiers;
}

// 按 显示宽度 × 设备像素比 求所需物理像素，向上取整到最近一档，避免模糊；超过最大档取最大档
export function pickResponsive(displayWidth, dpr, tiers, { dprCap = DPR_CAP } = {}) {
  if (!Array.isArray(tiers) || tiers.length === 0 || !(displayWidth > 0) || !(dpr > 0)) return null;
  const sorted = [...tiers].sort((a, b) => a - b);
  const need = Math.ceil(displayWidth * Math.min(dpr, dprCap));
  return sorted.find((width) => width >= need) ?? sorted[sorted.length - 1];
}

// 既有接口：按显示尺寸取 2 倍以内的档，避免下采样浪费
export function pickSize(displayWidth, dpr, available) {
  const need = Math.ceil(displayWidth * Math.min(dpr, 2));
  const sorted = [...available].sort((a, b) => a - b);
  return sorted.find((w) => w >= need) ?? sorted[sorted.length - 1] ?? null;
}

// ---- 结论二：懒加载阈值 ----
// 阈值 = 网络往返时间 × 滚动速度：RTT 内用户会滚过的距离，提前这么多开始加载。
// 夹在 [min, max]：太近滚到才加载会白屏，太远失去懒加载意义。
export function lazyMargin({
  rttMs = DEFAULT_RTT_MS,
  scrollSpeed = DEFAULT_SCROLL_SPEED,
  min = LAZY_MARGIN_MIN,
  max = LAZY_MARGIN_MAX,
} = {}) {
  if (!(rttMs >= 0) || !(scrollSpeed >= 0) || min < 0 || max < min) return -1;
  const raw = (rttMs / 1000) * scrollSpeed;
  return Math.round(Math.min(max, Math.max(min, raw)));
}

export const LAZY_MARGIN_DEFAULT = lazyMargin();

// 懒加载：距离视口多远开始加载，默认阈值由 RTT × 滚动速度估出
export function shouldLoad(distance, { margin = LAZY_MARGIN_DEFAULT } = {}) {
  if (!Number.isFinite(distance)) return false;
  return distance <= margin;
}

// ---- 结论三：格式协商 ----
// 按 Accept 头协商，而不是一刀切：avif 最省但老设备不支持，逐级回退 webp / jpeg。
// 内容类型只影响质量参数，不影响格式选择。
export function negotiateFormat(acceptHeader = '') {
  const accepts = String(acceptHeader)
    .split(',')
    .map((part) => {
      const [mime, ...params] = part.split(';').map((s) => s.trim());
      const qToken = params.find((p) => p.startsWith('q='));
      const q = qToken ? Number(qToken.slice(2)) : 1;
      return { mime, q: Number.isFinite(q) && q > 0 ? q : 0 };
    })
    .filter((a) => a.q > 0);
  if (accepts.some((a) => a.mime === 'image/avif')) return 'avif';
  if (accepts.some((a) => a.mime === 'image/webp')) return 'webp';
  return 'jpeg';
}

// 质量参数按内容类型取：照片低、截图图表高；未知格式返回 -1
export function qualityFor(contentType, format) {
  const table = QUALITY_BY_CONTENT[contentType] ?? QUALITY_BY_CONTENT.graphic;
  return table[format] ?? -1;
}

// 一次完整的选片决策：档位 + 格式 + 质量，纯函数保证重放一致
export function selectImage({
  displayWidth,
  dpr,
  acceptHeader = '',
  contentType = 'photo',
  tiers = sizeTiers(),
}) {
  const width = pickResponsive(displayWidth, dpr, tiers);
  const format = negotiateFormat(acceptHeader);
  return { width, format, quality: qualityFor(contentType, format) };
}

// ---- 宽高比占位：比例从原始尺寸算出，不写死，防 CLS ----
function gcd(a, b) {
  return b === 0 ? a : gcd(b, a % b);
}

export function aspectBox(naturalWidth, naturalHeight) {
  if (!(naturalWidth > 0) || !(naturalHeight > 0)) return null;
  const g = gcd(naturalWidth, naturalHeight);
  return {
    width: naturalWidth,
    height: naturalHeight,
    ratio: naturalWidth / naturalHeight,
    style: `aspect-ratio:${naturalWidth / g}/${naturalHeight / g}`,
  };
}

// 既有接口：占位按主色生成，避免布局跳动还要给宽高比
export function placeholder({ width, height, color = '#ddd' }) {
  return { ratio: height / width, color, style: `background:${color};aspect-ratio:${width}/${height}` };
}

// 首屏大图不做懒加载（在视口内、时机与直接加载相同，反而多一次判断），用 preload 提示优先下载
export function buildPreloadLink({ href, type, imagesrcset, media }) {
  const attrs = ['rel="preload"', 'as="image"', 'fetchpriority="high"'];
  if (type) attrs.push(`type="${type}"`);
  if (href) attrs.push(`href="${href}"`);
  if (imagesrcset) attrs.push(`imagesrcset="${imagesrcset}"`);
  if (media) attrs.push(`media="${media}"`);
  return `<link ${attrs.join(' ')}>`;
}

// ---- 格式策略排序：先按首屏传输量，再按构建耗时，平局按名称，保证确定性 ----
export function rankStrategies(metrics) {
  return [...metrics]
    .map((m) => ({ ...m }))
    .sort(
      (a, b) =>
        a.heroBytes - b.heroBytes ||
        a.buildMs - b.buildMs ||
        a.name.localeCompare(b.name),
    );
}

// 体积估算：格式压缩比不同，用基准图换算
export function estimateBytes(originalBytes, format) {
  const ratio = BYTES_RATIO[format];
  if (!ratio) return -1;
  return Math.round(originalBytes * ratio);
}
