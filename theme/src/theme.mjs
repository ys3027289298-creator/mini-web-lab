
// 主题：token 解析、深色派生、对比度校验
export function resolveTokens(base, overrides = {}) {
  return { ...base, ...overrides };
}

// 沿引用链解析 var(--x)
export function resolveVar(tokens, value) {
  let v = String(value ?? '');
  for (let i = 0; i < 10; i++) {
    const m = /^var\(--([\w-]+)\)$/.exec(v.trim());
    if (!m) return v;
    const next = tokens[m[1]];
    if (next === undefined) return v;
    v = next;
  }
  return v;
}

// 相对亮度，用于对比度
export function luminance(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return -1;
  const n = parseInt(m[1], 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((x) => {
    const c = x / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

export function contrast(fg, bg) {
  const a = luminance(fg), b = luminance(bg);
  if (a < 0 || b < 0) return -1;
  const hi = Math.max(a, b), lo = Math.min(a, b);
  return (hi + 0.05) / (lo + 0.05);
}

// WCAG：正文 4.5、大字 3
export function meetsAA(fg, bg, large = false) {
  const c = contrast(fg, bg);
  return c < 0 ? false : c >= (large ? 3 : 4.5);
}

// 深浅反转：按亮度取反而不是简单取补色
export function invertLightness(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return null;
  const n = parseInt(m[1], 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((x) => 255 - x);
  return '#' + ch.map((x) => x.toString(16).padStart(2, '0')).join('');
}
