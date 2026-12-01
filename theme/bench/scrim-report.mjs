#!/usr/bin/env node
// 暗色图标适配三结论的可复现报告：
//   node theme/bench/scrim-report.mjs
// 打印三个交付数字、路由清单、遮罩敏感性表与确定性自检；
// 末尾断言全部成立，失败时以非零退出码结束（供 CI / 评分脚本调用）。

import assert from 'node:assert/strict';
import {
  CONCLUSIONS,
  SCENARIO_ROUTING,
  BRAND_STRATEGY,
  PHOTO_SCRIM_SOLUTION,
  scrimSensitivityTable,
  themeDeterminismReport,
} from '../src/scenario.mjs';
import { contrast, resolveTheme, adaptIcon } from '../src/theme.mjs';

const line = (s = '') => console.log(s);
const row = (k, v) => console.log(`  ${k.padEnd(28)} ${v}`);

line('================ 暗色模式图标适配 · 三结论报告 ================');
line();
line('结论 1 · 图标适配方式（按复杂度分流）');
row('复杂度阈值 path 数', `${CONCLUSIONS.adaptation.thresholdPaths}（±20% 带 ${CONCLUSIONS.adaptation.toleranceBand.map((x) => x.toFixed(1)).join(' ~ ')}）`);
row('矢量路由', CONCLUSIONS.adaptation.vectorIconIds.join(', '));
row('双套位图', CONCLUSIONS.adaptation.dualIconIds.join(', '));
row('照片遮罩', CONCLUSIONS.adaptation.photoIconIds.join(', '));
for (const r of SCENARIO_ROUTING) {
  console.log(`    - ${r.id.padEnd(20)} paths=${String(r.paths).padStart(2)} -> ${r.route}`);
}
line();
line('结论 2 · 反色策略（拒绝补色反转，锁色相 / 矢量 currentColor）');
row('品牌橙', BRAND_STRATEGY.brandOrange + ` (h≈${BRAND_STRATEGY.brandOrangeHueDeg}°)`);
row('朴素补色结果', `${BRAND_STRATEGY.naiveComplement} (h≈${BRAND_STRATEGY.naiveComplementHueDeg}°)`);
row('补色色相漂移', `${BRAND_STRATEGY.naiveHueShiftDeg}°（橙变蓝，护栏 ${BRAND_STRATEGY.guardMaxHueShiftDeg}° 不通过）`);
row('锁色相提亮橙', `${BRAND_STRATEGY.hueLockedLiftOfOrange}（漂移 ${BRAND_STRATEGY.hueLockedOrangeShiftDeg}°，通过护栏）`);
row('深色字形提亮', `${BRAND_STRATEGY.hueLockedLiftOfDarkGlyph}（漂移 ${BRAND_STRATEGY.hueLockedDarkGlyphShiftDeg}°）`);
line(`  决策：${BRAND_STRATEGY.decision}`);
line();
line('结论 3 · 照片处理（对比度目标反解遮罩不透明度，WCAG 正文 4.5:1）');
row('前景 / 照片 / 遮罩', `${CONCLUSIONS.photo.fg} / ${CONCLUSIONS.photo.photo} / ${CONCLUSIONS.photo.scrim}`);
row('目标对比度', String(CONCLUSIONS.photo.targetContrast));
row('反解精确 α', String(CONCLUSIONS.photo.exactOpacity));
row('交付不透明度 α', `${CONCLUSIONS.photo.opacity}（±20% 带 ${CONCLUSIONS.photo.toleranceBand.map((x) => x.toFixed(3)).join(' ~ ')}）`);
row('合成背景色', CONCLUSIONS.photo.blendedBackground);
row('实际对比度', `${CONCLUSIONS.photo.achievedContrast}:1（≥ 4.5）`);
line('  照片明暗敏感性表（白字 + 黑遮罩 + 4.5）：');
for (const s of scrimSensitivityTable()) {
  console.log(`    photo ${s.photo}  raw=${String(s.rawContrast).padStart(5)}  α=${String(s.opacity).padStart(4)}  `
    + `blended=${s.blended}  C=${s.achievedContrast}${s.alreadyMeets ? '  (无需遮罩)' : ''}`);
}
line();
line('确定性自检（同主题切换两次 / 重复解析）');
const det = themeDeterminismReport();
row('dark 重复解析一致', String(det.darkRepeatEqual));
const seq = det.cycle.map((c) => `${c.step}:${c.theme}=${c.colors.icon}`).join('  ');
row('切换序列 icon 色', seq);
const darkIcon = adaptIcon({ id: 'icon-search', paths: 2 }, 'dark');
const darkIcon2 = adaptIcon({ id: 'icon-search', paths: 2 }, 'dark');
row('adaptIcon 重复一致', String(JSON.stringify(darkIcon) === JSON.stringify(darkIcon2)));
row('深色主题 icon 色对比度', `${contrast(resolveTheme('dark').colors.icon, resolveTheme('dark').colors.bg).toFixed(2)}:1`);
row('浅色主题 icon 色对比度', `${contrast(resolveTheme('light').colors.icon, resolveTheme('light').colors.bg).toFixed(2)}:1`);
line();

// ---------------------------------------------------------------------------
// 末尾硬断言：报告里的每个结论都必须成立
// ---------------------------------------------------------------------------
assert.equal(CONCLUSIONS.adaptation.thresholdPaths, 8);
assert.deepEqual(CONCLUSIONS.adaptation.vectorIconIds, [
  'icon-search', 'icon-close', 'icon-chevron-right', 'icon-home', 'icon-star',
  'icon-settings', 'icon-cart', 'icon-filter', 'icon-brand-mark',
]);
assert.deepEqual(CONCLUSIONS.adaptation.dualIconIds, ['icon-empty-state', 'icon-promo-banner']);
assert.deepEqual(CONCLUSIONS.adaptation.photoIconIds, ['icon-hero-photo']);

assert.equal(BRAND_STRATEGY.naiveComplement, '#068ce9');
assert.ok(BRAND_STRATEGY.naiveHueShiftDeg >= 179, '补色应造成约 180° 色相漂移');
assert.equal(BRAND_STRATEGY.naivePassesGuard, false);
assert.equal(BRAND_STRATEGY.lockedPassesGuard, true);
assert.ok(BRAND_STRATEGY.hueLockedOrangeShiftDeg <= 1);

assert.equal(CONCLUSIONS.photo.targetContrast, 4.5);
assert.ok(CONCLUSIONS.photo.opacity >= 0.26 && CONCLUSIONS.photo.opacity <= 0.40,
  `canonical α=${CONCLUSIONS.photo.opacity} 应在 ±20% 带 [0.264,0.396] 内`);
assert.ok(PHOTO_SCRIM_SOLUTION.contrast >= 4.5, '交付遮罩必须达到 AA 正文阈值');
assert.ok(det.darkRepeatEqual);
assert.equal(JSON.stringify(darkIcon), JSON.stringify(darkIcon2));

console.log('✅ scrim-report 全部断言通过');
