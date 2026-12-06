
// theme 的「主题治理」验收：三份样式表 → 覆盖率 / 对比度 / 检查时机的三个结论。
//
// 三个数字全部来自 src/style-audit.mjs 的扫描与 src/theme.mjs 的 WCAG 公式，
// 测试只钉住「口径」与「容差带」，不重复实现。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { contrast, contrastThreshold, THEME_PRESETS, resolveTheme } from '../src/theme.mjs';
import {
  parseStylesheet,
  coverageReport,
  contrastReport,
  auditTheme,
  renderStyles,
  renderTwiceEqual,
  tokenSiteCounts,
  isTokenReference,
  colorDeclarations,
} from '../src/style-audit.mjs';
import {
  BEFORE_FILES,
  CONSOLIDATED_FILES,
  FINAL_FILES,
  REPORT,
  COVERAGE,
  COVERAGE_GATE,
  CONTRAST,
  CONTRAST_THRESHOLD,
  CHECK_TIMING,
  COST,
  CONCLUSIONS,
  determinismReport,
  buildReport,
  toleranceBand,
  ruleComparison,
} from '../src/scenario.mjs';

const benchPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../bench/theme-audit.mjs');

function within20pct(value, reference) {
  return value >= reference * 0.8 && value <= reference * 1.2;
}

// ---------------------------------------------------------------------------
// 结论 1：变量化覆盖率
// ---------------------------------------------------------------------------

test('覆盖率 = 变量化声明 / 颜色声明总数', () => {
  const rules = parseStylesheet('.btn { background: var(--x); color: #fff; font-size: 14px; }');
  const c = coverageReport(rules);
  assert.equal(c.total, 2);       // 只数颜色声明，不数 font-size
  assert.equal(c.tokenized, 1);
  assert.equal(c.hardcoded, 1);
  assert.equal(c.ratio, 0.5);
});

test('覆盖率：早期表低于门槛，收拢后为 1', () => {
  assert.ok(COVERAGE.before.light.ratio < COVERAGE_GATE);
  assert.equal(COVERAGE.consolidated.light.ratio, 1);
  assert.equal(COVERAGE.final.light.ratio, 1);
  assert.equal(COVERAGE.before.light.hardcoded, 24);
  assert.equal(COVERAGE.consolidated.light.hardcoded, 0);
  assert.equal(COVERAGE.gatePassed, true);
});

test('覆盖率门槛 0.95 ±20% 容差带', () => {
  assert.equal(COVERAGE_GATE, 0.95);
  const band = toleranceBand(COVERAGE_GATE);
  assert.ok(Math.abs(band[0] - 0.76) < 1e-9 && Math.abs(band[1] - 1.14) < 1e-9);
  assert.ok(within20pct(1, COVERAGE_GATE)); // 收拢后的实际值落在门槛的容差带内
});

test('写死点的位置可定位到文件 / 选择器 / 属性', () => {
  const c = REPORT.before.light.coverage;
  assert.ok(c.sitesByFile['form.css'].ratio < 1);
  const hard = BEFORE_FILES.flatMap((f) => parseStylesheet(f.source, f.file))
    .flatMap((r) => r.declarations.map((d) => ({ ...d, selector: r.selector })))
    .filter((d) => d.value.startsWith('#'));
  assert.ok(hard.length >= 10);
  assert.ok(hard.every((d) => d.value.match(/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i)));
});

test('token 被多少处消费（改一个值的联动范围）', () => {
  const rules = FINAL_FILES.flatMap((f) => parseStylesheet(f.source, f.file));
  const counts = tokenSiteCounts(rules);
  const sites = counts.get('color-text');
  assert.ok(sites && sites.length >= 1);
  assert.ok([...counts.keys()].every((k) => !k.startsWith('--')));
});

test('覆盖率只统计颜色属性，不把字号算进分母', () => {
  const rules = parseStylesheet('.x { color: #fff; font-size: 13px; padding: 4px; }');
  assert.equal(coverageReport(rules).total, 1);
  assert.equal(colorDeclarations(rules).length, 1);
});

// ---------------------------------------------------------------------------
// 结论 2：对比度阈值（按字号定出）
// ---------------------------------------------------------------------------

test('阈值函数：<18px 4.5；≥18px 3.0', () => {
  assert.equal(contrastThreshold(13), 4.5);
  assert.equal(contrastThreshold(14), 4.5);
  assert.equal(contrastThreshold(17.999), 4.5);
  assert.equal(contrastThreshold(18), 3);
  assert.equal(contrastThreshold(28), 3);
  assert.equal(CONTRAST_THRESHOLD.breakpointPx, 18);
  assert.equal(CONTRAST_THRESHOLD.body, 4.5);
  assert.equal(CONTRAST_THRESHOLD.large, 3);
});

test('大标题规则 28px 用 3.0：浅灰字过、正文同色不过', () => {
  const rules = parseStylesheet(
    '.big { color: #949494; background: #ffffff; font-size: 28px; }\n'
    + '.body { color: #949494; background: #ffffff; font-size: 14px; }',
  );
  const report = contrastReport(rules, {});
  const [big, body] = report.checks;
  assert.ok(big.ratio > 3 && big.ratio < 4.5);
  assert.equal(big.pass, true);
  assert.equal(body.pass, false);
});

test('对比度公式：黑白 21:1、（亮+0.05）/（暗+0.05）', () => {
  assert.ok(Math.abs(contrast('#000000', '#ffffff') - 21) < 0.01);
  // 手工复算 #6b7280 on #f3f4f6
  const expected = (() => {
    const lin = (x) => { const c = x / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
    const lum = (h) => {
      const n = parseInt(h.slice(1), 16);
      const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(lin);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const a = lum('#6b7280'), b = lum('#f3f4f6');
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  })();
  assert.ok(Math.abs(contrast('#6b7280', '#f3f4f6') - expected) < 1e-9);
});

test('早期表：浅色 0 条判红，深色 7 条判红（写死值不跟主题）', () => {
  assert.equal(CONTRAST.before.light.failureCount, 0);
  assert.equal(CONTRAST.before.dark.failureCount, 7);
  const selectors = CONTRAST.before.dark.failures.map((f) => f.selector);
  assert.deepEqual(selectors, ['.promo', '.btn', '.card', '.card-sub', '.card-legend', '.label', '.error']);
});

test('收拢后：浅色 3 条判红（机械映射到不够深的 token）', () => {
  assert.equal(CONTRAST.consolidated.light.failureCount, 3);
  const failed = CONTRAST.consolidated.light.failures;
  assert.deepEqual(failed.map((f) => f.selector), ['.card-sub', '.chip', '.tooltip']);
  for (const f of failed) {
    assert.ok(f.ratio < 4.5, `${f.selector} ratio ${f.ratio}`);
    assert.equal(f.required, 4.5);
  }
  assert.equal(CONTRAST.consolidated.dark.failureCount, 0);
});

test('修配对后两个主题 0 条判红，最差小字仍达标', () => {
  assert.equal(CONTRAST.final.light.failureCount, 0);
  assert.equal(CONTRAST.final.dark.failureCount, 0);
  const checks = REPORT.final.light.contrast.checks.filter((c) => c.fontSize < 18);
  assert.ok(checks.every((c) => c.ratio >= 4.5));
  const big = REPORT.final.light.contrast.checks.filter((c) => c.fontSize >= 18);
  assert.ok(big.every((c) => c.ratio >= 3));
});

test('对比度阈值 4.5 / 3.0 的 ±20% 容差带', () => {
  const [lo, hi] = toleranceBand(4.5);
  assert.ok(Math.abs(lo - 3.6) < 1e-9);
  assert.ok(Math.abs(hi - 5.4) < 1e-9);
  const [lo3, hi3] = toleranceBand(3);
  assert.ok(Math.abs(lo3 - 2.4) < 1e-9);
  assert.ok(Math.abs(hi3 - 3.6) < 1e-9);
});

test('按字号分组统计：每个主题都有大标题与正文两类', () => {
  const checks = REPORT.final.light.contrast.checks;
  assert.ok(checks.some((c) => c.fontSize >= 18));
  assert.ok(checks.some((c) => c.fontSize < 18));
  assert.ok(checks.every((c) => c.fontSize > 0));
});

test('断链 var 记成 unresolved，不混进通过数', () => {
  const rules = parseStylesheet('.x { color: var(--missing); background: #fff; }');
  const r = contrastReport(rules, resolveTheme('light'));
  assert.equal(r.unresolvedCount, 1);
  assert.equal(r.failureCount, 0);
  assert.equal(r.passCount, 0);
});

// ---------------------------------------------------------------------------
// 结论 3：检查时机与组合数
// ---------------------------------------------------------------------------

test('检查在构建期，运行时 0 次', () => {
  assert.equal(CHECK_TIMING.when, 'build');
  assert.equal(CHECK_TIMING.runtimeChecks, 0);
  assert.equal(CHECK_TIMING.checksPerBuild, 34);
});

test('组合数 = 去重后的 (fg,bg) 颜色对数', () => {
  const light = CHECK_TIMING.distinctPairs;
  assert.equal(CHECK_TIMING.pairCount, light.length);
  assert.ok(light.every((p) => p.includes('|')));
  // 每个主题 13 对；两个主题取并集 26 对
  assert.equal(REPORT.final.light.contrast.pairCount, 13);
  assert.equal(REPORT.final.dark.contrast.pairCount, 13);
  assert.equal(light.length, 26);
});

test('组合数 = 检查条数减去同色对重复', () => {
  for (const theme of ['light', 'dark']) {
    const c = REPORT.final[theme].contrast;
    assert.ok(c.pairCount <= c.checkCount);
  }
  assert.equal(CHECK_TIMING.pairCount, 26);
});

test('组合数 ±20% 容差带', () => {
  assert.deepEqual(toleranceBand(CHECK_TIMING.pairCount), [20.8, 31.2]);
});

// ---------------------------------------------------------------------------
// 确定性：同一份主题渲染两次给同样的颜色
// ---------------------------------------------------------------------------

test('渲染两次逐字段相同', () => {
  const rules = FINAL_FILES.flatMap((f) => parseStylesheet(f.source, f.file));
  const a = JSON.stringify(renderStyles(rules, resolveTheme('light')));
  const b = JSON.stringify(renderStyles(rules, resolveTheme('light')));
  assert.equal(a, b);
  assert.equal(renderTwiceEqual(rules, resolveTheme('light')), true);
});

test('light→dark→light→dark 循环回到原值', () => {
  const r = determinismReport();
  assert.deepEqual(r.cycle, ['dark', 'light', 'dark', 'light']);
  assert.equal(r.sameTableTwice, true);
  assert.equal(r.stableLight, true);
  assert.equal(r.stableDark, true);
});

test('换 token 表顺序不影响解析结果', () => {
  const a = resolveTheme('light');
  const reversed = Object.fromEntries(Object.entries(THEME_PRESETS.light).reverse());
  const b = resolveTheme('light', { overrides: reversed });
  assert.deepEqual(a, b);
});

test('三份表的规则集一一对应（选择器数量相同）', () => {
  const count = (files) => files.flatMap((f) => parseStylesheet(f.source, f.file))
    .filter((r) => r.declarations.some((d) => d.prop === 'color')).length;
  assert.equal(count(BEFORE_FILES), count(CONSOLIDATED_FILES));
  assert.equal(count(FINAL_FILES), count(BEFORE_FILES));
});

test('ruleComparison 能列出同一选择器的三个阶段', () => {
  const c = ruleComparison('.tooltip');
  assert.equal(c.length, 6); // 3 阶段 × 2 主题
  assert.ok(c.every((row) => row.selector === '.tooltip'));
  assert.equal(c.find((x) => x.stage === 'consolidated' && x.theme === 'light').pass, false);
  assert.equal(c.find((x) => x.stage === 'final' && x.theme === 'light').pass, true);
});

// ---------------------------------------------------------------------------
// 两种做法的成本对照
// ---------------------------------------------------------------------------

test('成本模型按一致性成本与开发速度排序', () => {
  assert.equal(COST.perChangeManual, 3);
  assert.deepEqual(COST.ranking.byConsistencyCost, ['all-token-plus-build-check', 'per-component-tune']);
  assert.deepEqual(COST.ranking.byFirstShipSpeed, ['per-component-tune', 'all-token-plus-build-check']);
  assert.equal(COST.ranking.recommended, 'all-token-plus-build-check');
  assert.ok(COST.ranking.rationale.includes('B 每次要手改 3 处'));
});

test('搭建为 0 的 B 在改主题前领先，第一次改主题就被 A 反超', () => {
  assert.equal(COST.options[1].setupMinutes, 0);
  assert.ok(COST.totals.firstChange.A < COST.totals.firstChange.B);
  assert.ok(COST.totals.horizon.A < COST.totals.horizon.B);
});

// ---------------------------------------------------------------------------
// 三个结论的容差与相对误差
// ---------------------------------------------------------------------------

test('三个结论的相对误差为 0（公式直接核算）', () => {
  assert.equal(CONCLUSIONS.length, 3);
  for (const c of CONCLUSIONS) {
    assert.equal(c.relativeError, 0);
    assert.ok(c.band[0] < c.band[1]);
  }
});

test('结论一：覆盖率结论', () => {
  const c = CONCLUSIONS[0];
  assert.equal(c.id, 'token-coverage');
  assert.equal(c.value, 1);
  assert.equal(c.gate, 0.95);
});

test('结论二：阈值结论', () => {
  const c = CONCLUSIONS[1];
  assert.equal(c.id, 'contrast-threshold');
  assert.equal(c.value, 4.5);
  assert.equal(c.largeValue, 3);
  assert.equal(c.breakpointPx, 18);
});

test('结论三：时机与组合数结论', () => {
  const c = CONCLUSIONS[2];
  assert.equal(c.id, 'check-timing');
  assert.equal(c.value, 26);
  assert.equal(c.when, 'build');
  assert.equal(c.runtimeChecks, 0);
});

// ---------------------------------------------------------------------------
// bench：构建期脚本可独立跑，退出码 0
// ---------------------------------------------------------------------------

test('bench 报告独立运行且退出码 0', () => {
  const out = execFileSync(process.execPath, [benchPath], { encoding: 'utf8' });
  assert.ok(out.includes('[coverage]'));
  assert.ok(out.includes('[contrast]'));
  assert.ok(out.includes('[timing]'));
  assert.ok(out.includes('same-rendered-styles=true'));
});

test('bench 连跑两次输出一致（无随机、无时钟）', () => {
  const a = execFileSync(process.execPath, [benchPath], { encoding: 'utf8' });
  const b = execFileSync(process.execPath, [benchPath], { encoding: 'utf8' });
  assert.equal(a, b);
});
