// 暗色模式图标适配题的「可执行规格」：
//
// 题面没有给具体色值/图标清单，这里固定一份与真实 App 一致的图标清单和
// 一个可复现的照片采样，三个交付结论全部由 theme.mjs 的公式/规则导出，
// 而不是手写常量：
//   结论 1（适配方式）：ICON_COMPLEXITY_LIMIT = 8 条 path 为分流阈值，
//           清单内每个图标由 recommendIconRoute 确定性路由；
//   结论 2（反色策略）：品牌橙 #F97316 的 RGB 补色是 #068CE9（色相漂移
//           恰好 180°，橙变蓝）；锁色相提亮漂移 0°，护栏 MAX_HUE_SHIFT_DEG=15；
//   结论 3（照片处理）：白字 #FFFFFF + 代表色 #B0B0B0 的照片 + 黑遮罩，
//           目标 WCAG 正文 4.5:1，solveScrimOpacity 反解出遮罩不透明度。
//
// 本模块无随机、无时钟、无 IO；同一份清单导入/运行任意次结果相同。

import {
  WCAG_BODY_CONTRAST,
  ICON_COMPLEXITY_LIMIT,
  MAX_HUE_SHIFT_DEG,
  ICON_ROUTE,
  invertLightness,
  hexToHsl,
  hueDistance,
  hueLockedLift,
  brandTransformIsSafe,
  recommendIconRoute,
  solveScrimOpacity,
  contrast,
  resolveTheme,
  adaptIcon,
  toggleThemeName,
} from './theme.mjs';

export {
  WCAG_BODY_CONTRAST,
  ICON_COMPLEXITY_LIMIT,
  MAX_HUE_SHIFT_DEG,
  ICON_ROUTE,
  resolveTheme,
  adaptIcon,
  toggleThemeName,
};

// 题面「橙色变蓝」的 canonical 品牌橙（Tailwind orange-500，最常见的品牌橙之一）
export const SCENARIO_BRAND_ORANGE = '#F97316';

// 朴素 RGB 逐通道补色反转（= CSS filter: invert(1) 的通道运算，
// 也等于旧实现 invertLightness）：橙 → 蓝，品牌色被破坏。
export const SCENARIO_NAIVE_COMPLEMENT = invertLightness(SCENARIO_BRAND_ORANGE);

// 照片场景的固定输入：照片头图做均值降采样后的代表色（亮调户外/商品图）。
// 白字压在该色上原始对比度只有 2.17:1，必须加遮罩。
export const SCENARIO_PHOTO_FG = '#FFFFFF';
export const SCENARIO_PHOTO_BASE = '#B0B0B0';
export const SCENARIO_PHOTO_SCRIM = '#000000';

export const SCENARIO_PHOTO = Object.freeze({
  id: 'icon-hero-photo',
  label: '首页头图照片（均值降采样代表色 #B0B0B0）',
  kind: 'photo',
  representativeHex: SCENARIO_PHOTO_BASE,
});

// 固定图标清单：覆盖题面的三类对象（简单图标 / 复杂图标 / 照片），
// 以及品牌色图标的反例。path 数是复杂度主度量。
export const SCENARIO_ICONS = Object.freeze([
  { id: 'icon-search', label: '搜索', paths: 2, colors: 1 },
  { id: 'icon-close', label: '关闭', paths: 2, colors: 1 },
  { id: 'icon-chevron-right', label: '右箭头', paths: 1, colors: 1 },
  { id: 'icon-home', label: '首页', paths: 3, colors: 1 },
  { id: 'icon-star', label: '收藏星', paths: 1, colors: 1 },
  { id: 'icon-settings', label: '设置（齿轮+中心孔）', paths: 2, colors: 1 },
  { id: 'icon-cart', label: '购物车', paths: 3, colors: 1 },
  { id: 'icon-filter', label: '筛选漏斗', paths: 4, colors: 1 },
  {
    id: 'icon-brand-mark',
    label: '品牌标识（橙色，不可补色反转）',
    paths: 4,
    colors: 1,
    brand: true,
  },
  {
    id: 'icon-empty-state',
    label: '空状态插画（复杂、多色、渐变）',
    paths: 24,
    colors: 5,
    hasGradient: true,
    srcSets: {
      light: '/icons/empty-state.light.png',
      dark: '/icons/empty-state.dark.png',
    },
  },
  {
    id: 'icon-promo-banner',
    label: '促销横幅插画（复杂位图）',
    paths: 14,
    colors: 4,
    srcSets: {
      light: '/icons/promo-banner.light.png',
      dark: '/icons/promo-banner.dark.png',
    },
  },
  SCENARIO_PHOTO,
]);

// 每个图标的确定性路由结果（清单顺序固定）
export const SCENARIO_ROUTING = Object.freeze(
  SCENARIO_ICONS.map((icon) => Object.freeze({
    id: icon.id,
    label: icon.label,
    paths: icon.paths ?? 0,
    route: recommendIconRoute(icon),
  })),
);

// 结论 2 的量化证据：同一只品牌橙，两种变换的色相漂移
const brandBeforeHsl = hexToHsl(SCENARIO_BRAND_ORANGE);
const brandNaiveHsl = hexToHsl(SCENARIO_NAIVE_COMPLEMENT);
const naiveHueShift = hueDistance(brandBeforeHsl.h, brandNaiveHsl.h);
const locked = hueLockedLift(SCENARIO_BRAND_ORANGE);
// 品牌橙本身是中亮橙，锁色相提亮到 0.94 会得到浅橙；
// 对「深色位图图标」的典型色 #1F2937 再验证一次锁色相提亮
const darkGlyph = '#1F2937';
const darkGlyphLift = hueLockedLift(darkGlyph);

export const BRAND_STRATEGY = Object.freeze({
  brandOrange: SCENARIO_BRAND_ORANGE,
  brandOrangeHueDeg: Number(brandBeforeHsl.h.toFixed(1)),
  naiveComplement: SCENARIO_NAIVE_COMPLEMENT,
  naiveComplementHueDeg: Number(brandNaiveHsl.h.toFixed(1)),
  naiveHueShiftDeg: Number(naiveHueShift.toFixed(1)),
  hueLockedLiftOfOrange: locked.hex,
  hueLockedOrangeShiftDeg: Number(locked.hueShift.toFixed(2)),
  hueLockedLiftOfDarkGlyph: darkGlyphLift.hex,
  hueLockedDarkGlyphShiftDeg: Number(darkGlyphLift.hueShift.toFixed(2)),
  guardMaxHueShiftDeg: MAX_HUE_SHIFT_DEG,
  naivePassesGuard: brandTransformIsSafe(SCENARIO_BRAND_ORANGE, SCENARIO_NAIVE_COMPLEMENT, MAX_HUE_SHIFT_DEG),
  lockedPassesGuard: brandTransformIsSafe(SCENARIO_BRAND_ORANGE, locked.hex, MAX_HUE_SHIFT_DEG),
  decision: '禁用 RGB 补色反转；简单/品牌图标走矢量 currentColor（品牌用 brand token）；'
    + '遗留深色位图如需运行时提亮，只允许 HSL 锁色相映射，色相差超过 '
    + `${MAX_HUE_SHIFT_DEG}° 的变换一律拒绝；复杂图标直接出两套设计稿。`,
});

// 结论 3：canonical 照片遮罩反解（模块加载时计算，结果固定）
export const PHOTO_SCRIM_SOLUTION = solveScrimOpacity({
  fg: SCENARIO_PHOTO_FG,
  photo: SCENARIO_PHOTO_BASE,
  target: WCAG_BODY_CONTRAST,
  scrim: SCENARIO_PHOTO_SCRIM,
});

// 遮罩不透明度对照片代表色的敏感性表：
// 不同照片明暗反解出的 α 不同，但「白字+黑遮罩+4.5」的公式用法不变。
export function scrimSensitivityTable(
  photos = ['#6E6E6E', '#808080', '#9A9A9A', '#A8A8A8', '#B0B0B0', '#C0C0C0', '#D0D0D0'],
) {
  return photos.map((photo) => {
    const rawContrast = contrast(SCENARIO_PHOTO_FG, photo);
    const r = solveScrimOpacity({
      fg: SCENARIO_PHOTO_FG, photo, target: WCAG_BODY_CONTRAST, scrim: SCENARIO_PHOTO_SCRIM,
    });
    return Object.freeze({
      photo,
      rawContrast: Number(rawContrast.toFixed(2)),
      opacity: r.opacity,
      exactOpacity: r.exactOpacity,
      achievedContrast: Number(r.contrast.toFixed(2)),
      blended: r.blended,
      alreadyMeets: r.alreadyMeets,
      feasible: r.feasible,
    });
  });
}

// 三个交付结论的汇总（DESIGN.md 与 bench 报告都引用它）。
// 容差带按题面「误差不超过两成」给出，测试钉住公式原值与容差带。
export const CONCLUSIONS = Object.freeze({
  adaptation: Object.freeze({
    index: 1,
    title: '图标的适配方式：按复杂度分流',
    thresholdPaths: ICON_COMPLEXITY_LIMIT,
    toleranceBand: [ICON_COMPLEXITY_LIMIT * 0.8, ICON_COMPLEXITY_LIMIT * 1.2],
    rule: 'path 数 ≤ 8 且单色（colors≤2）、无渐变 → 矢量 SVG + currentColor；'
      + 'path>8 / 渐变 / 多色 / 显式 complex → 浅色深色两套位图；照片 → 遮罩分支。',
    routes: SCENARIO_ROUTING,
    vectorIconIds: SCENARIO_ROUTING.filter((r) => r.route === ICON_ROUTE.VECTOR).map((r) => r.id),
    dualIconIds: SCENARIO_ROUTING.filter((r) => r.route === ICON_ROUTE.DUAL_RASTER).map((r) => r.id),
    photoIconIds: SCENARIO_ROUTING.filter((r) => r.route === ICON_ROUTE.PHOTO_SCRIM).map((r) => r.id),
  }),
  inversion: Object.freeze({
    index: 2,
    title: '反色的策略：不做补色反转，锁色相 / 走矢量',
    hueGuardDeg: MAX_HUE_SHIFT_DEG,
    toleranceBand: [MAX_HUE_SHIFT_DEG * 0.8, MAX_HUE_SHIFT_DEG * 1.2],
    ...BRAND_STRATEGY,
  }),
  photo: Object.freeze({
    index: 3,
    title: '照片的处理：对比度目标反解遮罩不透明度',
    targetContrast: WCAG_BODY_CONTRAST,
    toleranceBand: [PHOTO_SCRIM_SOLUTION.opacity * 0.8, PHOTO_SCRIM_SOLUTION.opacity * 1.2],
    fg: SCENARIO_PHOTO_FG,
    photo: SCENARIO_PHOTO_BASE,
    scrim: SCENARIO_PHOTO_SCRIM,
    opacity: PHOTO_SCRIM_SOLUTION.opacity,
    exactOpacity: PHOTO_SCRIM_SOLUTION.exactOpacity,
    achievedContrast: Number(PHOTO_SCRIM_SOLUTION.contrast.toFixed(3)),
    blendedBackground: PHOTO_SCRIM_SOLUTION.blended,
    formula: 'C = (L_hi + 0.05) / (L_lo + 0.05)；'
      + '给定 C=4.5 与前景亮度解出目标背景亮度 L*=(L_fg+0.05)/4.5-0.05，'
      + '再沿遮罩合成亮度轨迹反解 α。',
  }),
});

// 主题切换确定性自检：同一主题解析两次、light→dark→light→dark 两轮，
// 以及清单内每个图标在两种主题下的适配结果，全部可复现。
export function themeDeterminismReport() {
  const dark1 = resolveTheme('dark');
  const dark2 = resolveTheme('dark');
  const cycle = [];
  let name = 'light';
  for (let i = 0; i < 4; i++) {
    name = toggleThemeName(name);
    cycle.push({ step: i + 1, theme: name, colors: resolveTheme(name).colors });
  }
  const iconResults = SCENARIO_ICONS.map((icon) => ({
    id: icon.id,
    light: adaptIcon(icon, 'light'),
    dark: adaptIcon(icon, 'dark'),
    darkAgain: adaptIcon(icon, 'dark'),
  }));
  return {
    darkRepeatEqual: JSON.stringify(dark1.colors) === JSON.stringify(dark2.colors),
    cycle,
    iconResults,
  };
}

// 供 bench / 外部脚本一次性取全部结论
export function buildReport() {
  return {
    conclusions: CONCLUSIONS,
    sensitivity: scrimSensitivityTable(),
    determinism: {
      darkRepeatEqual: themeDeterminismReport().darkRepeatEqual,
    },
  };
}
