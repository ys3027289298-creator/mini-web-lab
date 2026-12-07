
// 头像：首字母、降级、尺寸、加载失败回退
export function initials(name, { max = 2 } = {}) {
  const s = String(name ?? "").trim();
  if (!s) return "?";
  // 中文取最后一个字，英文取首字母
  if (/[\u4e00-\u9fa5]/.test(s)) return s.slice(-max);
  return s.split(/\s+/).map((w) => w[0] ?? "").join("").slice(0, max).toUpperCase();
}

// 降级顺序：主图 → 备用图 → 首字母，任一级失败就退到下一级
export function pickSource(avatar) {
  if (avatar.url && !avatar.urlFailed) return { kind: "image", value: avatar.url };
  if (avatar.fallbackUrl && !avatar.fallbackFailed) return { kind: "image", value: avatar.fallbackUrl };
  return { kind: "initials", value: initials(avatar.name) };
}

// 尺寸：按名称取预设，未知尺寸拒绝而不是硬套
export function size(name) {
  const preset = { sm: 24, md: 40, lg: 64, xl: 96 };
  return preset[name] ?? { error: "unknown_size", name };
}

// 形状与边框：组头像要能叠在一起，叠的偏移按尺寸算
export function groupLayout(count, dimension, { overlap = 0.3 } = {}) {
  const step = dimension * (1 - overlap);
  return { width: dimension + step * Math.max(0, count - 1), step };
}

// ---------------------------------------------------------------------------
// 上传前的尺寸归一
//
// 问题：前端展示按固定宽高裁，原始图不归一，裁出来的人脸只剩半张。
// 归一是客户端职责：上传前把图裁成正方形，锚点由人脸位置定出；没有人脸时退回中心。
// 不经过 canvas 也能算：输入只需要原图宽高，加上检测结果（可空）。
// 纯函数，不读 DOM、不读时钟，同一组输入重放出同一个裁剪框。

// 人脸框到裁剪锚点的偏移：人脸中心落在裁剪框的哪个相对位置。
// 人脸贴边时锚点被夹回 [0, 1]，不会裁出超出原图的空白。
export function normalizeAnchor({ width, height, face } = {}) {
  if (!width || !height || width <= 0 || height <= 0) {
    return { ok: false, reason: 'bad_dimensions' };
  }
  if (!face) return { ok: true, anchorX: 0.5, anchorY: 0.5, source: 'center' };
  const faceSize = Math.max(Number(face.width) || 0, Number(face.height) || 0);
  if (faceSize <= 0) return { ok: true, anchorX: 0.5, anchorY: 0.5, source: 'center' };
  const cx = (face.x ?? 0) + (face.width ?? 0) / 2;
  const cy = (face.y ?? 0) + (face.height ?? 0) / 2;
  const clamp = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
  return { ok: true, anchorX: clamp(cx / width), anchorY: clamp(cy / height), source: 'face' };
}

// 裁剪框：边长取短边（正方形），锚点是人脸中心；偏移不得让框越出原图。
// 人脸框本身已经越界的（检测结果不可信），按中心处理。
export function cropRect({ width, height, face } = {}) {
  const a = normalizeAnchor({ width, height, face });
  if (!a.ok) return { ok: false, reason: a.reason };
  const side = Math.min(width, height);
  const maxX = width - side;
  const maxY = height - side;
  const clamp = (v, max) => Math.max(0, Math.min(max, v));
  const x = a.source === 'face' ? clamp(Math.round(a.anchorX * width - side / 2), maxX) : Math.round(maxX / 2);
  const y = a.source === 'face' ? clamp(Math.round(a.anchorY * height - side / 2), maxY) : Math.round(maxY / 2);
  return {
    ok: true,
    source: a.source,
    x,
    y,
    width: side,
    height: side,
    anchorX: a.anchorX,
    anchorY: a.anchorY,
  };
}

// 归一后的上报尺寸：按档位表取最接近且不小于目标档的值；没有可用档时退回原边长。
export function normalizeSize(side, available, target = 512) {
  if (!Number.isFinite(side) || side <= 0) return { ok: false, reason: 'bad_size' };
  const widths = [...available].filter((w) => Number.isFinite(w) && w > 0).sort((a, b) => a - b);
  if (!widths.length) return { ok: true, width: side, height: side, tier: null, downscale: false };
  const pick = widths.find((w) => w >= target) ?? widths[widths.length - 1];
  return { ok: true, width: pick, height: pick, tier: pick, downscale: pick < side };
}
