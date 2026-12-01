import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import {
  luminance,
  contrast,
  invertLightness,
  hexToRgb,
  rgbToHex,
  hexToHsl,
  hslToHex,
  hueDistance,
  compositeOverHex,
  targetBackgroundLuminance,
  solveScrimOpacity,
  huePreservingInvert,
  hueLockedLift,
  brandTransformIsSafe,
  iconComplexity,
  recommendIconRoute,
  routeIcon,
  solveOverlayOpacity,
  ICON_ROUTE,
  ICON_COMPLEXITY_LIMIT,
  MAX_HUE_SHIFT_DEG,
  WCAG_BODY_CONTRAST,
  THEME_PRESETS,
  toggleThemeName,
  resolveColorTable,
  resolveTheme,
  adaptIcon,
  rgbaFromHex,
} from '../src/theme.mjs';
import {
  SCENARIO_ICONS,
  SCENARIO_ROUTING,
  SCENARIO_BRAND_ORANGE,
  SCENARIO_NAIVE_COMPLEMENT,
  SCENARIO_PHOTO_FG,
  SCENARIO_PHOTO_BASE,
  BRAND_STRATEGY,
  PHOTO_SCRIM_SOLUTION,
  CONCLUSIONS,
  scrimSensitivityTable,
  themeDeterminismReport,
  buildReport,
} from '../src/scenario.mjs';

const benchPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../bench/scrim-report.mjs');

// 容差带断言：题面要求三个结论误差不超过两成
function within20pct(value, reference) {
  return value >= reference * 0.8 && value <= reference * 1.2;
}

// ---------------------------------------------------------------------------
// 颜色基础工具
// ---------------------------------------------------------------------------

test('hex/rgb/hsl 往返一致', () => {
  assert.deepEqual(hexToRgb('#F97316'), [249, 115, 22]);
  assert.equal(rgbToHex([249, 115, 22]), '#f97316');
  assert.equal(rgbToHex([300, -5, 128.6]), '#ff0081'); // 夹取 + 四舍五入（128.6→129=0x81）
  const hsl = hexToHsl('#F97316');
  assert.ok(Math.abs(hsl.h - 24.6) < 0.2);
  assert.ok(Math.abs(hsl.s - 0.95) < 0.02);
  assert.equal(hslToHex(hsl).toLowerCase(), '#f97316');
  assert.equal(hexToRgb('nope'), null);
  assert.equal(hexToHsl('nope'), null);
});

test('hueDistance 取最小夹角', () => {
  assert.equal(hueDistance(24.6, 204.6), 180);
  assert.ok(hueDistance(359, 1) <= 2);
  assert.ok(hueDistance(359.5, 0.5) <= 1);
  assert.ok(hueDistance(359.8, 0.2) < 0.5);
  assert.equal(hueDistance(10, 370), 0);
});

test('rgbaFromHex 与合成工具', () => {
  assert.equal(rgbaFromHex('#000000', 0.33), 'rgba(0, 0, 0, 0.33)');
  assert.equal(rgbaFromHex('#ffffff', 2), 'rgba(255, 255, 255, 1)');
  assert.equal(compositeOverHex('#B0B0B0', '#000000', 0), '#b0b0b0');
  assert.equal(compositeOverHex('#B0B0B0', '#000000', 1), '#000000');
  assert.equal(compositeOverHex('#B0B0B0', '#000000', 0.33), '#767676');
  assert.equal(compositeOverHex('bad', '#000000', 0.5), null);
});

// ---------------------------------------------------------------------------
// 结论 1：图标适配方式 —— 按复杂度分流，阈值 8（±20% 带 [6.4, 9.6]）
// ---------------------------------------------------------------------------

test('数字 1：复杂度阈值 = 8，且在自身 ±20% 容差带内', () => {
  assert.equal(ICON_COMPLEXITY_LIMIT, 8);
  assert.ok(within20pct(ICON_COMPLEXITY_LIMIT, 8));
  assert.deepEqual(CONCLUSIONS.adaptation.toleranceBand, [6.4, 9.6]);
});

test('清单路由：9 个简单/品牌图标走矢量，2 个复杂插画走双套，1 张照片走遮罩', () => {
  assert.equal(SCENARIO_ICONS.length, 12);
  assert.deepEqual(
    CONCLUSIONS.adaptation.vectorIconIds,
    ['icon-search', 'icon-close', 'icon-chevron-right', 'icon-home', 'icon-star',
      'icon-settings', 'icon-cart', 'icon-filter', 'icon-brand-mark'],
  );
  assert.deepEqual(CONCLUSIONS.adaptation.dualIconIds, ['icon-empty-state', 'icon-promo-banner']);
  assert.deepEqual(CONCLUSIONS.adaptation.photoIconIds, ['icon-hero-photo']);
  for (const row of SCENARIO_ROUTING) {
    const icon = SCENARIO_ICONS.find((x) => x.id === row.id);
    assert.equal(row.route, recommendIconRoute(icon));
    assert.equal(row.route, routeIcon(icon)); // 别名同一函数
  }
});

test('阈值边界：path=8 仍走矢量（≤），path=9 走双套', () => {
  assert.equal(recommendIconRoute({ id: 'b7', paths: 7 }), ICON_ROUTE.VECTOR);
  assert.equal(recommendIconRoute({ id: 'b8', paths: 8 }), ICON_ROUTE.VECTOR);
  assert.equal(recommendIconRoute({ id: 'b9', paths: 9 }), ICON_ROUTE.DUAL_RASTER);
  assert.equal(recommendIconRoute({ id: 'b20', paths: 20 }), ICON_ROUTE.DUAL_RASTER);
});

test('±20% 阈值扰动 [7,9] 不改变清单内真实图标的路由结论', () => {
  for (const limit of [6.4, 7, 8, 9, 9.6]) {
    const routes = SCENARIO_ICONS.map((icon) => recommendIconRoute(icon, { limit }));
    assert.deepEqual(
      routes.filter((r) => r === ICON_ROUTE.VECTOR).length,
      9,
      `limit=${limit} 时矢量数应保持 9`,
    );
    assert.deepEqual(
      routes.filter((r) => r === ICON_ROUTE.DUAL_RASTER).length,
      2,
      `limit=${limit} 时双套数应保持 2`,
    );
    assert.equal(routes.filter((r) => r === ICON_ROUTE.PHOTO_SCRIM).length, 1);
  }
});

test('硬性反例信号：照片 / 渐变 / 多色 / complex 标记优先于 path 数', () => {
  assert.equal(recommendIconRoute({ kind: 'photo', paths: 1 }), ICON_ROUTE.PHOTO_SCRIM);
  assert.equal(recommendIconRoute({ isPhoto: true, paths: 0 }), ICON_ROUTE.PHOTO_SCRIM);
  assert.equal(recommendIconRoute({ paths: 2, hasGradient: true }), ICON_ROUTE.DUAL_RASTER);
  assert.equal(recommendIconRoute({ paths: 2, colors: 3 }), ICON_ROUTE.DUAL_RASTER);
  assert.equal(recommendIconRoute({ paths: 1, complex: true }), ICON_ROUTE.DUAL_RASTER);
  assert.equal(recommendIconRoute({ paths: 2, colors: 2 }), ICON_ROUTE.VECTOR);
});

test('iconComplexity 是确定性整数分，照片为 Infinity', () => {
  assert.equal(iconComplexity({ paths: 2, colors: 1 }), 2);
  assert.equal(iconComplexity({ paths: 2, colors: 3 }), 6); // 2 + (3-1)*2
  assert.equal(iconComplexity({ paths: 2, hasGradient: true }), 8);
  assert.equal(iconComplexity({ kind: 'photo' }), Number.POSITIVE_INFINITY);
});

// ---------------------------------------------------------------------------
// 结论 2：反色策略 —— 朴素补色把品牌橙变蓝（180°），锁色相映射漂移 ≈ 0
// ---------------------------------------------------------------------------

test('数字 2：品牌橙 #F97316 的朴素补色是 #068CE9，色相漂移 180°', () => {
  assert.equal(SCENARIO_BRAND_ORANGE, '#F97316');
  assert.equal(SCENARIO_NAIVE_COMPLEMENT, '#068ce9');
  assert.equal(invertLightness(SCENARIO_BRAND_ORANGE), SCENARIO_NAIVE_COMPLEMENT);
  assert.ok(Math.abs(BRAND_STRATEGY.naiveHueShiftDeg - 180) < 0.1);
  assert.ok(BRAND_STRATEGY.naiveHueShiftDeg > MAX_HUE_SHIFT_DEG);
  assert.equal(BRAND_STRATEGY.naivePassesGuard, false);
  // 橙的色相在 15–45°，补色落在蓝区 180–240°
  assert.ok(hexToHsl(SCENARIO_BRAND_ORANGE).h >= 15 && hexToHsl(SCENARIO_BRAND_ORANGE).h <= 45);
  assert.ok(hexToHsl(SCENARIO_NAIVE_COMPLEMENT).h >= 180 && hexToHsl(SCENARIO_NAIVE_COMPLEMENT).h <= 240);
});

test('锁色相提亮保留橙色相，通过 15° 护栏', () => {
  const lifted = hueLockedLift(SCENARIO_BRAND_ORANGE);
  assert.equal(lifted.strategy, 'hue-locked-lift');
  assert.ok(lifted.hueShift <= MAX_HUE_SHIFT_DEG);
  assert.equal(BRAND_STRATEGY.lockedPassesGuard, true);
  assert.ok(BRAND_STRATEGY.hueLockedOrangeShiftDeg <= 1);
  // 旧的 huePreservingInvert（HSL L'=1-L）同样不换色相
  const inv = huePreservingInvert(SCENARIO_BRAND_ORANGE);
  assert.ok(hueDistance(hexToHsl(SCENARIO_BRAND_ORANGE).h, hexToHsl(inv).h) < 0.01);
  // 深色字形 #1F2937 提亮后成为浅灰蓝，在深底上对比度达标
  const glyph = hueLockedLift('#1F2937');
  assert.ok(glyph.hueShift <= MAX_HUE_SHIFT_DEG);
  assert.ok(contrast(glyph.hex, THEME_PRESETS.dark.bg) >= 4.5);
});

test('护栏函数对非法色值返回 false', () => {
  assert.equal(brandTransformIsSafe('#F97316', '#068ce9'), false);
  assert.equal(brandTransformIsSafe('#F97316', '#feede1'), true);
  assert.equal(brandTransformIsSafe('bad', '#000000'), false);
});

test('主题预设里的品牌色在各自背景上可见（暗色用提亮橙，对比度 ≥ 3 图形阈值）', () => {
  assert.ok(contrast(THEME_PRESETS.dark.brand, THEME_PRESETS.dark.bg) >= 3);
  assert.ok(contrast(THEME_PRESETS.light.brandStrong, THEME_PRESETS.light.bg) >= 4.5);
});

// ---------------------------------------------------------------------------
// 结论 3：照片遮罩不透明度由对比度目标反解（canonical α ≈ 0.33）
// ---------------------------------------------------------------------------

test('数字 3：canonical 场景反解 α≈0.326，交付 0.33，合成 #767676 达 4.54:1', () => {
  const r = PHOTO_SCRIM_SOLUTION;
  assert.equal(r.target, 4.5);
  assert.equal(r.fg, '#FFFFFF');
  assert.equal(r.photo, '#B0B0B0');
  assert.equal(r.scrim, '#000000');
  assert.ok(Math.abs(r.exactOpacity - 0.326) < 0.01, `exact=${r.exactOpacity}`);
  assert.equal(r.opacity, 0.33);
  assert.equal(r.blended, '#767676');
  assert.ok(r.contrast >= 4.5);
  assert.ok(within20pct(r.opacity, 0.33));
  assert.deepEqual(CONCLUSIONS.photo.toleranceBand.map((x) => Number(x.toFixed(3))), [0.264, 0.396]);
  assert.equal(CONCLUSIONS.photo.opacity, 0.33);
});

test('公式反解的目标背景亮度正确', () => {
  // 白前景 L=1：L*_dark = 1.05/4.5 - 0.05 = 0.18333…
  const { darker } = targetBackgroundLuminance(luminance('#FFFFFF'), 4.5);
  assert.ok(Math.abs(darker - (1.05 / 4.5 - 0.05)) < 1e-12);
  // #767676 的亮度应落在该值附近（8-bit 量化）
  assert.ok(Math.abs(luminance('#767676') - darker) < 0.01);
});

test('原始对比度不足时遮罩显著提升对比度；已是 AA 时 α=0', () => {
  assert.ok(contrast('#FFFFFF', '#B0B0B0') < 4.5); // 2.17
  const already = solveScrimOpacity({ fg: '#FFFFFF', photo: '#6E6E6E', target: 4.5 });
  assert.equal(already.alreadyMeets, true);
  assert.equal(already.opacity, 0);
  assert.equal(already.blended, '#6E6E6E');
});

test('求解器对任意组合成立：深色前景 + 白色遮罩走 lighter 方向', () => {
  // 深字 #111111 压在亮照片 #D0D0D0 上对比度不足，用白遮罩压亮背景？
  // 注意：深前景需要更暗的背景才高对比——这里用黑遮罩才对；
  // 白遮罩场景对应「深前景 + 暗照片」想把背景提亮到前景另一侧。
  const darkFg = '#111111';
  const darkPhoto = '#2A2A2A'; // 已经较暗，深字对比不足
  const r = solveScrimOpacity({ fg: darkFg, photo: darkPhoto, scrim: '#FFFFFF', target: 4.5 });
  assert.equal(r.feasible, true);
  assert.ok(r.opacity > 0);
  assert.ok(r.contrast >= 4.5, `contrast=${r.contrast}`);
  // 交付 α 下的实际合成色与对比度
  const blended = compositeOverHex(darkPhoto, '#FFFFFF', r.opacity);
  assert.equal(blended, r.blended);
  assert.ok(contrast(darkFg, blended) >= 4.5);
});

test('遮罩色轨迹无法达标时返回 feasible:false 而不是报错', () => {
  // 白前景 + 亮照片 + 白遮罩：整条轨迹都亮，永远拿不到 4.5
  const r = solveScrimOpacity({ fg: '#FFFFFF', photo: '#FFFFFF', scrim: '#FFFFFF', target: 4.5 });
  assert.equal(r.feasible, false);
  assert.equal(r.opacity, 1);
});

test('非法输入抛 RangeError', () => {
  assert.throws(() => solveScrimOpacity({ fg: 'red', photo: '#B0B0B0' }), RangeError);
  assert.throws(() => solveScrimOpacity({ fg: '#fff', photo: 'nope' }), RangeError);
  assert.throws(() => solveScrimOpacity({ fg: '#fff', photo: '#B0B0B0', target: 0 }), RangeError);
});

test('别名 solveOverlayOpacity 与主函数同一实现', () => {
  assert.equal(solveOverlayOpacity, solveScrimOpacity);
});

test('敏感性表：照片越亮所需 α 越大，且每档都达到 4.5', () => {
  const table = scrimSensitivityTable();
  assert.equal(table.length, 7);
  const byPhoto = Object.fromEntries(table.map((r) => [r.photo, r]));
  assert.ok(byPhoto['#B0B0B0'].opacity === 0.33);
  assert.ok(byPhoto['#C0C0C0'].opacity > byPhoto['#A8A8A8'].opacity);
  assert.ok(byPhoto['#A8A8A8'].opacity > byPhoto['#808080'].opacity);
  for (const row of table) {
    if (!row.alreadyMeets) assert.ok(row.achievedContrast >= 4.5, `${row.photo} C=${row.achievedContrast}`);
    assert.equal(row.feasible, true);
  }
});

// ---------------------------------------------------------------------------
// 主题解析与幂等：切换两次/解析顺序变化，最终颜色值不变
// ---------------------------------------------------------------------------

test('两套主题 token 齐全且正文/弱化文字对比度达标', () => {
  for (const name of ['light', 'dark']) {
    const t = resolveTheme(name);
    assert.ok(t.colors.text && t.colors.bg && t.colors.icon && t.colors.brand);
    assert.ok(contrast(t.colors.text, t.colors.bg) >= 4.5, `${name} text`);
    assert.ok(contrast(t.colors.textMuted, t.colors.bg) >= 4.5, `${name} muted`);
    assert.ok(contrast(t.colors.icon, t.colors.bg) >= 4.5, `${name} icon`);
  }
});

test('同一主题解析两次得到深相等结果（切换两次回原值）', () => {
  const a = resolveTheme('dark');
  const b = resolveTheme('dark');
  assert.deepEqual(a.colors, b.colors);
  assert.equal(a.colors.icon, '#F4F6FA');
  // light → dark → light → dark
  let name = 'light';
  const seen = [];
  for (let i = 0; i < 4; i++) {
    name = toggleThemeName(name);
    seen.push(resolveTheme(name).colors.icon);
  }
  assert.deepEqual(seen, ['#F4F6FA', '#1B1F27', '#F4F6FA', '#1B1F27']);
  assert.equal(toggleThemeName('dark'), 'light');
  assert.equal(toggleThemeName('light'), 'dark');
  assert.throws(() => toggleThemeName('sepia'), RangeError);
  assert.throws(() => resolveTheme('sepia'), RangeError);
});

test('token 解析与键顺序无关：链式 var 在不同插入顺序下结果相同', () => {
  const t1 = { a: 'var(--b)', b: 'var(--c)', c: '#123456', z: 'var(--a)' };
  const t2 = { z: 'var(--a)', c: '#123456', b: 'var(--c)', a: 'var(--b)' };
  const r1 = resolveColorTable(t1);
  const r2 = resolveColorTable(t2);
  assert.equal(r1.a, '#123456');
  assert.equal(r1.z, '#123456'); // 环被迭代上限截断前? z→a→b→c 正常解析
  assert.deepEqual(r1, r2);
});

test('断链原样保留、环不致死循环', () => {
  const r = resolveColorTable({ a: 'var(--missing)', b: 'var(--a)', c: 'var(--b)' });
  assert.equal(r.a, 'var(--missing)');
  assert.equal(r.b, 'var(--missing)');
  assert.equal(r.c, 'var(--missing)');
  const cyc = resolveColorTable({ x: 'var(--y)', y: 'var(--x)' });
  assert.ok(typeof cyc.x === 'string'); // 10 次迭代后安全返回字符串
});

test('resolveTheme 不修改预设，返回对象被冻结', () => {
  const before = JSON.stringify(THEME_PRESETS.dark);
  const t = resolveTheme('dark', { overrides: { icon: '#000000' } });
  assert.equal(t.colors.icon, '#000000');
  assert.equal(JSON.stringify(THEME_PRESETS.dark), before);
  assert.equal(Object.isFrozen(t), true);
  assert.equal(Object.isFrozen(t.colors), true);
  assert.throws(() => { t.colors.icon = '#fff'; }, TypeError);
});

test('overrides 里的 var 引用能解析到预设 token', () => {
  const t = resolveTheme('dark', { overrides: { myIcon: 'var(--icon)' } });
  assert.equal(t.colors.myIcon, '#F4F6FA');
});

// ---------------------------------------------------------------------------
// adaptIcon 统一出口：三类路由的最终颜色值 + 跨切换幂等
// ---------------------------------------------------------------------------

test('adaptIcon 矢量图标：普通图标取主题 icon token，品牌图标取 brand token', () => {
  const search = { id: 'icon-search', paths: 2 };
  const d = adaptIcon(search, 'dark');
  const l = adaptIcon(search, 'light');
  assert.equal(d.route, ICON_ROUTE.VECTOR);
  assert.equal(d.fill, '#F4F6FA');
  assert.equal(d.css, 'color:#F4F6FA;');
  assert.equal(l.fill, '#1B1F27');
  assert.ok(contrast(d.fill, THEME_PRESETS.dark.bg) >= 4.5);
  assert.ok(contrast(l.fill, THEME_PRESETS.light.bg) >= 4.5);

  const brand = { id: 'icon-brand-mark', paths: 4, brand: true };
  const db = adaptIcon(brand, 'dark');
  const lb = adaptIcon(brand, 'light');
  assert.equal(db.fillToken, 'brand');
  assert.equal(db.fill, '#FB923C');
  assert.equal(lb.fill, '#F97316');
  assert.equal(db.css, 'color:#FB923C;');
});

test('adaptIcon 复杂图标：按主题取两套位图地址', () => {
  const icon = SCENARIO_ICONS.find((x) => x.id === 'icon-empty-state');
  const d = adaptIcon(icon, 'dark');
  const l = adaptIcon(icon, 'light');
  assert.equal(d.route, ICON_ROUTE.DUAL_RASTER);
  assert.equal(d.src, '/icons/empty-state.dark.png');
  assert.equal(l.src, '/icons/empty-state.light.png');
  assert.match(d.css, /url\("\/icons\/empty-state\.dark\.png"\)/);
});

test('adaptIcon 照片：输出反解遮罩参数与 css，对比度达标', () => {
  const photo = SCENARIO_ICONS.find((x) => x.id === 'icon-hero-photo');
  const d = adaptIcon(photo, 'dark');
  assert.equal(d.route, ICON_ROUTE.PHOTO_SCRIM);
  assert.equal(d.overlay.opacity, 0.33);
  assert.ok(d.overlay.contrast >= 4.5);
  assert.equal(d.overlay.blendedBackground, '#767676');
  assert.equal(d.scrimRgba, 'rgba(0, 0, 0, 0.33)');
  assert.equal(d.css, 'background-color:rgba(0, 0, 0, 0.33);');
  assert.equal(d.finalColors.foreground, '#FFFFFF');
});

test('adaptIcon 缺 representativeHex 的照片抛错', () => {
  assert.throws(() => adaptIcon({ id: 'p', kind: 'photo' }, 'dark'), RangeError);
});

test('幂等总检：同一图标在主题切换序列的任意位置适配，结果逐字段相同', () => {
  const icons = SCENARIO_ICONS;
  const report = themeDeterminismReport();
  assert.equal(report.darkRepeatEqual, true);

  for (const icon of icons) {
    const darkA = adaptIcon(icon, 'dark');
    const lightA = adaptIcon(icon, 'light');
    // 先切到 light 再切回 dark，dark 结果必须与首次完全一致
    adaptIcon(icon, 'light');
    adaptIcon(icon, 'light');
    const darkB = adaptIcon(icon, 'dark');
    const darkC = adaptIcon(icon, 'dark');
    assert.deepEqual(darkB, darkA, `${icon.id} dark 往返后变化`);
    assert.deepEqual(darkC, darkA, `${icon.id} 重复调用变化`);
    // 报告里的 darkAgain 与 dark 一致
    const rec = report.iconResults.find((r) => r.id === icon.id);
    assert.deepEqual(rec.darkAgain, rec.dark);
    // 最终颜色值只取决于 (icon, themeName)，与解析顺序无关：
    // 用打乱键序的等价 overrides 再解析一次
    const shuffled = adaptIcon(icon, 'dark', {
      overrides: Object.fromEntries(Object.entries(THEME_PRESETS.dark).reverse()),
    });
    assert.equal(shuffled.finalColors && JSON.stringify(shuffled.finalColors),
      JSON.stringify(darkA.finalColors), `${icon.id} 覆盖表顺序影响了最终色`);
    assert.ok(lightA.theme === 'light' && darkA.theme === 'dark');
  }
});

test('buildReport 两次生成 JSON 完全一致（无随机/时钟）', () => {
  assert.equal(JSON.stringify(buildReport()), JSON.stringify(buildReport()));
});

// ---------------------------------------------------------------------------
// 可复现报告脚本：node theme/bench/scrim-report.mjs 退出码 0 且含通过标记
// ---------------------------------------------------------------------------

test('bench 报告脚本可运行且末尾断言通过', () => {
  const out = execFileSync(process.execPath, [benchPath], { encoding: 'utf8' });
  assert.match(out, /✅ scrim-report 全部断言通过/);
  assert.match(out, /交付不透明度 α\s+0\.33/);
  assert.match(out, /朴素补色结果\s+#068ce9/);
});
