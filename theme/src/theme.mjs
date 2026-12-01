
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

// ===========================================================================
// 暗色模式图标适配（题面场景的可执行内核）
//
// 三条结论各自有确定性入口，且全部是纯函数：
//   1. 复杂度分流 routeIcon / recommendIconRoute：简单图标 → 矢量 currentColor；
//      复杂图标 → 浅色/深色两套位图；照片 → 遮罩（见下）。
//   2. 反色策略 hueLockedLift / hueDistance：拒绝 RGB 补色反转（橙→蓝），
//      自动提亮只允许锁色相的 HSL 亮度映射，品牌色走矢量 token 或双套。
//   3. 照片遮罩 solveScrimOpacity：用 WCAG 对比度公式反解遮罩不透明度，
//      对任意前景/背景/遮罩色组合成立。
// 主题解析 resolveTheme 只从固定预设（+显式 overrides）派生，不读上一次
// 解析结果；所有 token 独立沿引用链解析、不回写表，因此切换多少次、
// 按什么顺序解析，最终颜色值都相同。
// ===========================================================================

// WCAG 正文（普通文本）AA 阈值 4.5；大字/UI 图形阈值 3
export const WCAG_CONTRAST = Object.freeze({ BODY_TEXT: 4.5, LARGE_TEXT: 3 });
export const WCAG_BODY_CONTRAST = WCAG_CONTRAST.BODY_TEXT;

// 结论 1 的阈值：单个图标 SVG path 数 ≤ 8 视为简单图标，走矢量。
// 设计系统里普通线性/填充图标通常 1–6 条 path；超过 8 条基本是插画级细节。
// ±20% 容差带 [6.4, 9.6]：阈值在 7–9 之间扰动不改变清单内任何图标的路由。
export const ICON_COMPLEXITY_LIMIT = 8;

// 结论 2 的护栏：自动颜色变换允许的最大色相差（度）。补色反转对品牌橙
// 产生 180° 色相偏移，远超该护栏，必须拒绝；锁色相映射偏移为 0。
export const MAX_HUE_SHIFT_DEG = 15;

// 深色位图被迫运行时提亮时，映射到的目标 HSL 亮度（与深色主题文字色接近）
export const ICON_LIFT_LIGHTNESS = 0.94;

export const ICON_ROUTE = Object.freeze({
  VECTOR: 'vector-current-color', // 简单图标：矢量，用当前文字色填充
  DUAL_RASTER: 'dual-raster',     // 复杂图标：浅色/深色两套位图
  PHOTO_SCRIM: 'photo-scrim',     // 照片：不反色不重着色，加半透明遮罩
});

const HEX_RE = /^#?([0-9a-f]{6})$/i;

// #rrggbb → [r,g,b]（0–255）；非法返回 null
export function hexToRgb(hex) {
  const m = HEX_RE.exec(String(hex ?? ''));
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// [r,g,b]（可带小数）→ #rrggbb，通道夹取并四舍五入
export function rgbToHex(rgb) {
  const [r, g, b] = rgb.map((x) => Math.max(0, Math.min(255, Math.round(Number(x) || 0))));
  return '#' + [r, g, b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

// #rrggbb → { h: 0–360, s: 0–1, l: 0–1 }（HSL）
export function hexToHsl(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return null;
  const [r, g, b] = rgb.map((x) => x / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  let h = 0;
  let s = 0;
  if (d !== 0) {
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0));
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
  }
  return { h, s, l };
}

// { h,s,l } → #rrggbb
export function hslToHex({ h, s, l }) {
  const hn = ((Number(h) % 360) + 360) % 360 / 360;
  const sn = Math.max(0, Math.min(1, Number(s)));
  const ln = Math.max(0, Math.min(1, Number(l)));
  if (sn === 0) {
    const v = Math.round(ln * 255);
    return rgbToHex([v, v, v]);
  }
  const q = ln < 0.5 ? ln * (1 + sn) : ln + sn - ln * sn;
  const p = 2 * ln - q;
  const hue2rgb = (t) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return rgbToHex([hue2rgb(hn + 1 / 3) * 255, hue2rgb(hn) * 255, hue2rgb(hn - 1 / 3) * 255]);
}

// 两个色相之间的最小夹角（0–180）
export function hueDistance(a, b) {
  const d = Math.abs((((Number(a) - Number(b)) % 360) + 360) % 360);
  return Math.min(d, 360 - d);
}

// 连续 RGB 的 WCAG 相对亮度（与 luminance(hex) 同一公式，不经过 8-bit 量化）
export function luminanceRgb([r, g, b]) {
  const ch = [r, g, b].map((x) => {
    const c = x / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

// 带透明度的十六进制颜色 → rgba() 字符串
export function rgbaFromHex(hex, alpha) {
  const rgb = hexToRgb(hex);
  if (!rgb) return null;
  const a = Math.max(0, Math.min(1, Number(alpha) || 0));
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${Math.round(a * 1000) / 1000})`;
}

// CSS source-over 半透明合成（sRGB 通道线性插值，与浏览器渲染遮罩一致）。
// 返回量化后的 #rrggbb；alpha 夹取到 [0,1]。
export function compositeOverHex(baseHex, scrimHex, alpha) {
  const base = hexToRgb(baseHex);
  const scrim = hexToRgb(scrimHex);
  if (!base || !scrim) return null;
  const a = Math.max(0, Math.min(1, Number(alpha) || 0));
  return rgbToHex(base.map((v, i) => v * (1 - a) + scrim[i] * a));
}

// 同上但保留小数通道，供反解时的亮度二分使用（避免 8-bit 量化噪声）
export function compositeOverRgb(baseHex, scrimHex, alpha) {
  const base = hexToRgb(baseHex);
  const scrim = hexToRgb(scrimHex);
  if (!base || !scrim) return null;
  const a = Math.max(0, Math.min(1, Number(alpha) || 0));
  return base.map((v, i) => v * (1 - a) + scrim[i] * a);
}

// 给定前景相对亮度与目标对比度 T，反解背景应有的相对亮度。
// WCAG 对比度 C = (L_hi + 0.05) / (L_lo + 0.05)，背景可在前景两侧各有一个解。
export function targetBackgroundLuminance(fgLuminance, target) {
  const Lf = Number(fgLuminance);
  const T = Number(target);
  return {
    darker: (Lf + 0.05) / T - 0.05,  // 背景比前景暗：C = (Lf+0.05)/(Lb+0.05)
    lighter: T * (Lf + 0.05) - 0.05, // 背景比前景亮：C = (Lb+0.05)/(Lf+0.05)
  };
}

/**
 * 反解照片遮罩的最小不透明度。
 *
 * 模型：遮罩色 scrim 以透明度 α 按 source-over 合成到照片 photo 上，
 * 合成背景的相对亮度沿 α∈[0,1] 从 L(photo) 单调移动到 L(scrim)。
 * 先用对比度公式解出目标背景亮度 L*（取遮罩轨迹可达的那一个方向），
 * 再二分反解 α；最后按设计步进 step（默认 0.01）向上取整并用 8-bit
 * 量化后的真实色复核对比度，保证交付的 α 一定达标。
 *
 * 对任意前景/照片/遮罩色组合成立；遮罩色本身无法把对比度推到目标时
 * 返回 feasible:false 与 α=1（调用方应换遮罩色，例如深色前景配白遮罩）。
 */
export function solveScrimOpacity({
  fg,
  photo,
  target = WCAG_BODY_CONTRAST,
  scrim = '#000000',
  step = 0.01,
} = {}) {
  const Lf = luminance(fg);
  const Lb0 = luminance(photo);
  const Ls = luminance(scrim);
  if (Lf < 0 || Lb0 < 0 || Ls < 0) throw new RangeError('solveScrimOpacity: 非法颜色值');
  if (!(Number(target) > 0)) throw new RangeError('solveScrimOpacity: target 必须为正数');

  const c0 = contrast(fg, photo);
  if (c0 >= target) {
    return {
      opacity: 0, exactOpacity: 0, contrast: c0, target,
      feasible: true, alreadyMeets: true, blended: photo, scrim, fg, photo,
    };
  }

  const { darker, lighter } = targetBackgroundLuminance(Lf, target);
  const trackLo = Math.min(Lb0, Ls);
  const trackHi = Math.max(Lb0, Ls);
  const eps = 1e-9;
  let Lstar = null;
  let direction = null;
  if (darker >= trackLo - eps && darker <= trackHi + eps) {
    Lstar = Math.max(trackLo, Math.min(trackHi, darker));
    direction = 'darker';
  } else if (lighter >= trackLo - eps && lighter <= trackHi + eps) {
    Lstar = Math.max(trackLo, Math.min(trackHi, lighter));
    direction = 'lighter';
  }

  if (Lstar === null) {
    return {
      opacity: 1, exactOpacity: 1, contrast: contrast(fg, scrim), target,
      feasible: false, alreadyMeets: false, blended: scrim, scrim, fg, photo,
      reason: '遮罩色轨迹无法达到目标对比度，需要更换遮罩色（如深前景配白遮罩）',
    };
  }

  // 二分 α，使合成色亮度 = L*（亮度对 α 严格单调）
  const blendL = (a) => luminanceRgb(compositeOverRgb(photo, scrim, a));
  const LAt0 = blendL(0);
  const increasing = Ls >= Lb0;
  let aLo = 0;
  let aHi = 1;
  for (let i = 0; i < 60; i++) {
    const m = (aLo + aHi) / 2;
    const Lm = blendL(m);
    if ((Lm >= Lstar) === increasing) aHi = m;
    else aLo = m;
  }
  const exact = (aLo + aHi) / 2;

  // 设计取值向上取到 step：遮罩只会加深/加亮，取整方向保守
  const stepped = Math.min(1, Math.ceil(exact / step - 1e-9) * step);
  let opacity = Math.round(stepped * 1000) / 1000;
  let blended = compositeOverHex(photo, scrim, opacity);
  let achieved = contrast(fg, blended);
  for (let guard = 0; achieved < target && opacity < 1 && guard < 200; guard++) {
    opacity = Math.min(1, Math.round((opacity + step) * 1000) / 1000);
    blended = compositeOverHex(photo, scrim, opacity);
    achieved = contrast(fg, blended);
  }

  return {
    opacity,
    exactOpacity: Number(exact.toFixed(4)),
    contrast: achieved,
    target,
    feasible: true,
    alreadyMeets: false,
    direction,
    targetLuminance: Lstar,
    blended,
    scrim,
    fg,
    photo,
  };
}

// 结论 2：锁色相的亮度反转（HSL 空间 L' = 1 - L，H/S 不变）。
// 与 invertLightness 的 RGB 逐通道补色不同：品牌橙 #F97316 (h≈24.6°)
// 不会变成 #068CE9 (h≈204.6° 的蓝)，色相漂移为 0。
export function huePreservingInvert(hex) {
  const hsl = hexToHsl(hex);
  if (!hsl) return null;
  return hslToHex({ h: hsl.h, s: hsl.s, l: 1 - hsl.l });
}

/**
 * 深色位图的运行时提亮策略：锁色相、把亮度映射到目标浅色。
 * 中性灰图标（低饱和）直接提到近白；带品牌色的深色图标保留橙色相、
 * 变成浅橙而不是补色蓝。返回结果带 hueShift，可用 MAX_HUE_SHIFT_DEG 护栏验收。
 */
export function hueLockedLift(hex, { targetLightness = ICON_LIFT_LIGHTNESS } = {}) {
  const hsl = hexToHsl(hex);
  if (!hsl) return null;
  const lifted = hslToHex({ h: hsl.h, s: hsl.s, l: targetLightness });
  const after = hexToHsl(lifted);
  const hueShift = hueDistance(hsl.h, after.h);
  return { hex: lifted, from: hex, hslBefore: hsl, hslAfter: after, hueShift, strategy: 'hue-locked-lift' };
}

// 品牌色安全护栏：变换前后色相差超过阈值即判定为「补色式误转」，拒绝
export function brandTransformIsSafe(beforeHex, afterHex, maxHueShift = MAX_HUE_SHIFT_DEG) {
  const a = hexToHsl(beforeHex);
  const b = hexToHsl(afterHex);
  if (!a || !b) return false;
  return hueDistance(a.h, b.h) <= maxHueShift;
}

// 图标复杂度：以 path 数为主，颜色数与渐变加权（确定性整数分，仅用于排序/诊断）
export function iconComplexity(icon) {
  if (!icon || typeof icon !== 'object') return 0;
  if (icon.kind === 'photo' || icon.isPhoto) return Number.POSITIVE_INFINITY;
  const paths = Number(icon.paths ?? icon.pathCount ?? 0) || 0;
  const colors = Number(icon.colors ?? (Array.isArray(icon.palette) ? icon.palette.length : 1)) || 1;
  return paths + Math.max(0, colors - 1) * 2 + (icon.hasGradient ? 6 : 0);
}

/**
 * 结论 1 的路由规则（按图标复杂度分流）：
 *  - 照片类（kind:'photo' / isPhoto）→ photo-scrim（不能反色/重着色）；
 *  - path 数 > limit（默认 8），或含渐变，或颜色数 > 2，或显式 complex → dual-raster；
 *  - 其余简单单色图标 → vector-current-color（SVG + currentColor）。
 */
export function recommendIconRoute(icon, { limit = ICON_COMPLEXITY_LIMIT } = {}) {
  if (!icon || typeof icon !== 'object') return ICON_ROUTE.VECTOR;
  if (icon.kind === 'photo' || icon.isPhoto) return ICON_ROUTE.PHOTO_SCRIM;
  const paths = Number(icon.paths ?? icon.pathCount ?? 0) || 0;
  const colors = Number(icon.colors ?? (Array.isArray(icon.palette) ? icon.palette.length : 1)) || 1;
  const complex =
    paths > limit ||
    icon.hasGradient === true ||
    colors > 2 ||
    icon.complex === true;
  return complex ? ICON_ROUTE.DUAL_RASTER : ICON_ROUTE.VECTOR;
}

// 命名别名：路由 / 遮罩反解的常见叫法
export const routeIcon = recommendIconRoute;
export const solveOverlayOpacity = solveScrimOpacity;

// 主题 token 预设：只放「最终颜色值」，切换主题永远从这里派生，不就地修改。
// 所有正文/弱化文字对各自背景的对比度都 ≥ 4.5（见场景测试）。
export const THEME_PRESETS = Object.freeze({
  light: Object.freeze({
    bg: '#FFFFFF',
    surface: '#F6F7F9',
    text: '#1B1F27',      // 对白底 16.5:1
    textMuted: '#5B6472', // 对白底 6.0:1
    icon: '#1B1F27',      // 普通简单图标的 currentColor
    brand: '#F97316',     // 品牌橙（图形/标识用，保持品牌色）
    brandStrong: '#C2410C', // 品牌橙正文（对白底 5.2:1）
    scrim: '#000000',
    scrimFg: '#FFFFFF',
  }),
  dark: Object.freeze({
    bg: '#0F1115',
    surface: '#171A21',
    text: '#F4F6FA',      // 对深底 17.5:1
    textMuted: '#9AA4B2', // 对深底 7.5:1
    icon: '#F4F6FA',      // 普通简单图标的 currentColor（深色位图问题的矢量答案）
    brand: '#FB923C',     // 暗色下提亮的品牌橙（对深底 8.4:1，色相仍是橙）
    brandStrong: '#FDBA74',
    scrim: '#000000',
    scrimFg: '#FFFFFF',
  }),
});

export const THEME_NAMES = Object.freeze(['light', 'dark']);

// 纯函数：主题名 → 另一个主题名（不依赖当前已解析颜色，切换两次必回原值）
export function toggleThemeName(name) {
  if (name === 'dark') return 'light';
  if (name === 'light') return 'dark';
  throw new RangeError(`未知主题：${name}`);
}

/**
 * 全量解析一张 token 表中的 var(--x) 引用链。
 * 每个键都针对同一张「原始表」独立解析，绝不把解析结果回写进表，
 * 因此键的遍历/解析顺序不影响结果；断链返回原串，环由 resolveVar 的
 * 迭代上限兜底。
 */
export function resolveColorTable(raw) {
  const table = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const key of Object.keys(table)) {
    out[key] = resolveVar(table, table[key]);
  }
  return out;
}

/**
 * 解析一套主题：固定预设 + 显式 overrides（后者可含 var 引用）。
 * 返回冻结的 { name, colors }；同一主题重复调用/反复切换得到 deepEqual 结果。
 */
export function resolveTheme(themeName = 'light', { overrides = {}, presets = THEME_PRESETS } = {}) {
  const preset = presets[themeName];
  if (!preset) throw new RangeError(`未知主题：${themeName}`);
  const raw = { ...preset, ...(overrides || {}) };
  const colors = resolveColorTable(raw);
  return Object.freeze({ name: themeName, colors: Object.freeze(colors) });
}

/**
 * 把一个图标描述适配到指定主题，返回可直接用于渲染的确定性结果。
 * 这是三条结论的统一出口：
 *  - vector-current-color：给出 fill（普通图标取 icon token，品牌图标取 brand token）与 css；
 *  - dual-raster：给出该主题对应的位图 srcSets；
 *  - photo-scrim：给出反解出的遮罩 color/opacity/实际对比度与 css。
 * 纯函数：同样的 (icon, themeName) 无论调用多少次、在主题切换序列的什么位置，结果一致。
 */
export function adaptIcon(icon, themeName, options = {}) {
  const theme = resolveTheme(themeName, options);
  const route = recommendIconRoute(icon, options);
  const id = icon?.id ?? icon?.name ?? 'icon';

  if (route === ICON_ROUTE.VECTOR) {
    const fillToken = icon.fillToken ?? (icon.brand ? 'brand' : 'icon');
    const fill = theme.colors[fillToken] ?? theme.colors.text;
    return Object.freeze({
      id, theme: themeName, route, fillToken, fill,
      css: `color:${fill};`,
      finalColors: Object.freeze({ [fillToken]: fill }),
    });
  }

  if (route === ICON_ROUTE.DUAL_RASTER) {
    const src =
      icon.srcSets?.[themeName] ??
      icon.sources?.[themeName] ??
      icon.src?.[themeName] ??
      (typeof icon.src === 'string' ? icon.src : null);
    return Object.freeze({
      id, theme: themeName, route, src,
      css: src ? `background-image:url("${src}");` : '',
      finalColors: Object.freeze({}),
    });
  }

  // PHOTO_SCRIM
  const fg = theme.colors.scrimFg || '#FFFFFF';
  const photo = icon.representativeHex ?? icon.photoHex ?? icon.baseHex ?? null;
  if (!photo || luminance(photo) < 0) {
    throw new RangeError(`照片图标 ${id} 需要合法的 representativeHex（用于反解遮罩）`);
  }
  const solved = solveScrimOpacity({
    fg,
    photo,
    target: options.target ?? WCAG_BODY_CONTRAST,
    scrim: theme.colors.scrim || '#000000',
  });
  const scrimRgba = rgbaFromHex(solved.scrim, solved.opacity);
  return Object.freeze({
    id, theme: themeName, route,
    overlay: Object.freeze({
      color: solved.scrim,
      opacity: solved.opacity,
      exactOpacity: solved.exactOpacity,
      contrast: solved.contrast,
      target: solved.target,
      blendedBackground: solved.blended,
      feasible: solved.feasible,
    }),
    css: `background-color:${scrimRgba};`,
    scrimRgba,
    finalColors: Object.freeze({
      foreground: fg,
      scrim: solved.scrim,
      scrimOpacity: solved.opacity,
      blendedBackground: solved.blended,
    }),
  });
}
