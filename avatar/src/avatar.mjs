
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
