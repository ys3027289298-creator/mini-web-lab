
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
// 设计 token 的「源头」与变体解析
// ===========================================================================
// resolveTokens 是旧接口（浅合并，保持向后兼容）。
// 下面的 THEME_PRESETS 是一份冻结的固定预设色值表，按 light/dark 各一套。
// 注意：深浅两套不是互相派生的，各自独立写定，避免 dark 依赖 light 的
// 某一处改动导致的连锁漂移。

export const THEME_PRESETS = Object.freeze({
  // 浅色：白底 + 灰面 + 蓝主色。数值按 WCAG 反算到正文阈值 4.5。
  light: Object.freeze({
    'color-bg': '#ffffff',          // 页面底
    'color-surface': '#f3f4f6',     // 卡片面
    'color-raised': '#e5e7eb',      // 浮起/分隔面
    'color-text': '#111827',        // 正文
    'color-text-muted': '#5b6472',  // 次要文本
    'color-text-subtle': '#6b7280',  // 辅助/说明
    'color-text-faint': '#949494',  // 仅大字/大标题可用的极浅字
    'color-primary': '#2563eb',
    'color-primary-strong': '#1d4ed8',
    'color-primary-soft': '#93c5fd',
    'color-on-primary': '#ffffff',
    'color-on-primary-strong': '#ffffff',
    'color-on-primary-soft': '#0f172a',
    'color-danger': '#b91c1c',
    'color-danger-soft': '#fee2e2',
    'color-on-danger': '#ffffff',
    'color-on-danger-soft': '#991b1b',
    'color-success-soft': '#bbf7d0',
    'color-on-success-soft': '#14532d',
    'color-warning-soft': '#fef3c7',
    'color-on-warning-soft': '#78350f',
    'color-focus': '#1d4ed8',
    'color-border': '#e5e7eb',
  }),
  dark: Object.freeze({
    'color-bg': '#0f1115',
    'color-surface': '#1a1d23',
    'color-raised': '#232830',
    'color-text': '#f4f6fa',
    'color-text-muted': '#a3adbb',
    'color-text-subtle': '#8b95a5',
    'color-text-faint': '#a7b0bd',
    'color-primary': '#60a5fa',
    'color-primary-strong': '#93c5fd',
    'color-primary-soft': '#1e3a8a',
    'color-on-primary': '#0b1020',
    'color-on-primary-strong': '#0b1020',
    'color-on-primary-soft': '#dbeafe',
    'color-danger': '#f87171',       // 深底上的危险色：作为前景文字也要 ≥4.5
    'color-danger-soft': '#7f1d1d',
    'color-on-danger': '#ffffff',
    'color-on-danger-soft': '#fecaca',
    'color-success-soft': '#14532d',
    'color-on-success-soft': '#bbf7d0',
    'color-warning-soft': '#78350f',
    'color-on-warning-soft': '#fef3c7',
    'color-focus': '#93c5fd',
    'color-border': '#2b313a',
  }),
});

// ===========================================================================
// 细字阈值：字号定出对比度门槛
// ===========================================================================
// WCAG 2.x 的「大字」定义是 18pt（=24px）或 14pt 粗体（约 18.66px）。
// 题面给的口径是：<18px 要求 ≥4.5；大标题 3.0。
// 因此阈值函数按「声明字号(px)」定出，而不是按属性猜测。
export const WCAG_CONTRAST = Object.freeze({ BODY_TEXT: 4.5, LARGE_TEXT: 3 });
export const BODY_TEXT_PX = 18; // 题面口径：<18px 按小字（4.5），≥18px 按大字（3.0）
export const LARGE_TEXT_PX = 24; // WCAG 的 18pt 换算，仅作文档口径参考

export function contrastThreshold(fontSizePx) {
  const px = Number(fontSizePx);
  if (!Number.isFinite(px) || px < 0) return null;
  return px >= BODY_TEXT_PX ? WCAG_CONTRAST.LARGE_TEXT : WCAG_CONTRAST.BODY_TEXT;
}

// ===========================================================================
// 深色派生：确定性主题解析（同输入两次同输出）
// ===========================================================================
// resolveTheme 只从固定预设解析，回读只读预设本身，不回写、不缓存派生。
export function resolveTheme(name, { overrides = {} } = {}) {
  const base = THEME_PRESETS[name];
  if (!base) throw new Error(`未知主题: ${name}`);
  const merged = resolveTokens(base, overrides);
  const out = {};
  for (const k of Object.keys(merged)) out[k] = resolveVar(merged, merged[k]);
  return out;
}

// 主题切换：light ↔ dark，纯名字变换
export function toggleThemeName(name) {
  return name === 'dark' ? 'light' : 'dark';
}

// 同时进行的两套主题的最终色值
export function resolveColorTable(raw = THEME_PRESETS.light) {
  const out = {};
  for (const [k, v] of Object.entries(raw)) out[k] = resolveVar(raw, v);
  return out;
}
