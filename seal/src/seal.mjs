
// 电子印章：位置约束、跨页、骑缝、防重叠
export function place(seal, page, { margin = 20 } = {}) {
  const w = page.width - margin * 2;
  const h = page.height - margin * 2;
  if (seal.width > w || seal.height > h) return { ok: false, reason: 'too_large' };
  return {
    ok: true,
    x: Math.min(Math.max(seal.x, margin), page.width - margin - seal.width),
    y: Math.min(Math.max(seal.y, margin), page.height - margin - seal.height),
  };
}

// 骑缝：跨两页的章要各压一半，两半合起来才完整
export function acrossPages(seal, { pages = 2 } = {}) {
  if (pages < 2) return { ok: false, reason: 'need_two_pages' };
  const half = seal.width / 2;
  return {
    ok: true,
    parts: [
      { page: 1, x: seal.x + half, y: seal.y, width: half, offsetX: -half },
      { page: 2, x: 0, y: seal.y, width: half, offsetX: 0 },
    ],
  };
}

// 重叠：多个章之间要保持距离，否则看不清
export function overlap(a, b, { minGap = 4 } = {}) {
  const dx = Math.abs((a.x + a.width / 2) - (b.x + b.width / 2));
  const dy = Math.abs((a.y + a.height / 2) - (b.y + b.height / 2));
  const needX = (a.width + b.width) / 2 + minGap;
  const needY = (a.height + b.height) / 2 + minGap;
  return { overlapped: dx < needX && dy < needY, dx, dy };
}

// 层级：章要压住正文但不能压住关键信息（比如金额）
export function layer(seal, protectedAreas = []) {
  const hits = protectedAreas.filter((p) => overlap(seal, p).overlapped);
  return { ok: hits.length === 0, conflicts: hits.length };
}
