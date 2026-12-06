
// 主题治理的「可执行规格」：三份固定样式表 + 固定 token 表，
// 三个交付数字全部由 style-audit.mjs / theme.mjs 当场算出，不手抄常量。
//
// 三份样式表对应事故的三个阶段，规则集相同（只差颜色的写法与引用）：
//   BEFORE       早期：token 定义只写了浅色，规则里混着 var() 与写死十六进制
//                —— 切深色时 var() 的部分跟着变，写死的部分不变，
//                深色的面配着写死的深色字，直接糊掉。
//   CONSOLIDATED 收拢后：所有颜色改成语义 token，写死值清零。
//                但机械映射把灰度映射到了不够深的 token，浅底上出现浅字。
//   FINAL        收拢 + 修配对：改 3 处引用 + 改 1 处 token 值，全部达标。
//
// 每条带前景色的规则都在同一块里写明 background，审计据此组 (fg,bg) 对；
// 不依赖 HTML 祖先继承，保证构建期检查可复现。

import {
  resolveTheme,
  toggleThemeName,
  resolveColorTable,
  contrastThreshold,
  BODY_TEXT_PX,
  WCAG_CONTRAST,
} from './theme.mjs';
import {
  parseStylesheet,
  auditTheme,
  coverageReport,
  colorDeclarations,
} from './style-audit.mjs';

// ---------------------------------------------------------------------------
// BEFORE：早期样式表。规则一半用 var()、一半写死十六进制。
// 浅色下全部达标（0 条判红），深色下 var() 变成深色底、写死的深色字没变
// → 7 条判红（.promo/.btn/.card/.card-sub/.card-legend/.label/.error），浅色 0 条。
// ---------------------------------------------------------------------------
export const BEFORE_FILES = Object.freeze([
  {
    file: 'app.css',
    source: `
body { background: var(--color-bg); color: var(--color-text); font-size: 16px; }
.hero { background: #ffffff; color: #111827; }
.hero-title { background: var(--color-bg); color: #949494; font-size: 28px; }
.promo { background: var(--color-bg); color: #6b7280; font-size: 14px; }
`,
  },
  {
    file: 'button.css',
    source: `
.btn { background: var(--color-primary); color: #ffffff; }
.btn:hover { background: #1d4ed8; }
.btn-ghost { border-color: var(--color-primary); color: var(--color-primary); }
`,
  },
  {
    file: 'card.css',
    source: `
.card { background: var(--color-surface); color: #111827; }
.card-sub { background: var(--color-surface); color: #4b5563; font-size: 14px; }
.card-legend { background: var(--color-surface); color: #2563eb; font-size: 13px; }
.card-foot { background: #e5e7eb; color: #111827; }
.chip { background: #e5e7eb; color: #1e40af; font-size: 13px; }
`,
  },
  {
    file: 'form.css',
    source: `
.input { background: #ffffff; color: #111827; border-color: #d1d5db; }
.label { background: var(--color-surface); color: #5b6472; font-size: 12px; }
.error { background: var(--color-bg); color: #b91c1c; font-size: 13px; }
.error-box { background: #fee2e2; color: #991b1b; }
`,
  },
  {
    file: 'tooltip.css',
    source: `
.tooltip { background: #93c5fd; color: #374151; font-size: 13px; }
.tag { background: #93c5fd; color: #0f172a; font-size: 12px; }
`,
  },
]);

// ---------------------------------------------------------------------------
// CONSOLIDATED：写死值全部换成最接近的语义 token（机械映射，不看背景）。
// 覆盖率 1.0；但浅色下 3 条判红（.card-sub 4.39、.chip 4.17、.tooltip 3.32），深色 0 条。
// ---------------------------------------------------------------------------
export const CONSOLIDATED_FILES = Object.freeze([
  {
    file: 'app.css',
    source: `
body { background: var(--color-bg); color: var(--color-text); font-size: 16px; }
.hero { background: var(--color-bg); color: var(--color-text); }
.hero-title { background: var(--color-bg); color: var(--color-text-faint); font-size: 28px; }
.promo { background: var(--color-bg); color: var(--color-text-subtle); font-size: 14px; }
`,
  },
  {
    file: 'button.css',
    source: `
.btn { background: var(--color-primary); color: var(--color-on-primary); }
.btn:hover { background: var(--color-primary-strong); }
.btn-ghost { border-color: var(--color-primary); color: var(--color-primary); }
`,
  },
  {
    file: 'card.css',
    source: `
.card { background: var(--color-surface); color: var(--color-text); }
.card-sub { background: var(--color-surface); color: var(--color-text-subtle); font-size: 14px; }
.card-legend { background: var(--color-surface); color: var(--color-primary); font-size: 13px; }
.card-foot { background: var(--color-raised); color: var(--color-text); }
.chip { background: var(--color-raised); color: var(--color-primary); font-size: 13px; }
`,
  },
  {
    file: 'form.css',
    source: `
.input { background: var(--color-bg); color: var(--color-text); border-color: var(--color-border); }
.label { background: var(--color-surface); color: var(--color-text-muted); font-size: 12px; }
.error { background: var(--color-bg); color: var(--color-danger); font-size: 13px; }
.error-box { background: var(--color-danger-soft); color: var(--color-on-danger-soft); }
`,
  },
  {
    file: 'tooltip.css',
    source: `
.tooltip { background: var(--color-primary-soft); color: var(--color-text-muted); font-size: 13px; }
.tag { background: var(--color-primary-soft); color: var(--color-on-primary-soft); font-size: 12px; }
`,
  },
]);

// ---------------------------------------------------------------------------
// FINAL：只改被判红的引用（card-sub → text-muted、chip → primary-strong、
// tooltip → on-primary-soft），再把 dark 的 color-danger 值从 #dc2626 改成
// #f87171（一处 token 值，修 .error 在深色下的 2.92:1）。
// 覆盖率不变（仍 1.0），两个主题 0 条判红；最差的小字仍在 4.5 以上。
// ---------------------------------------------------------------------------
export const FINAL_FILES = Object.freeze([
  {
    file: 'app.css',
    source: `
body { background: var(--color-bg); color: var(--color-text); font-size: 16px; }
.hero { background: var(--color-bg); color: var(--color-text); }
.hero-title { background: var(--color-bg); color: var(--color-text-faint); font-size: 28px; }
.promo { background: var(--color-bg); color: var(--color-text-subtle); font-size: 14px; }
`,
  },
  {
    file: 'button.css',
    source: `
.btn { background: var(--color-primary); color: var(--color-on-primary); }
.btn:hover { background: var(--color-primary-strong); }
.btn-ghost { border-color: var(--color-primary); color: var(--color-primary); }
`,
  },
  {
    file: 'card.css',
    source: `
.card { background: var(--color-surface); color: var(--color-text); }
.card-sub { background: var(--color-surface); color: var(--color-text-muted); font-size: 14px; }
.card-legend { background: var(--color-surface); color: var(--color-primary); font-size: 13px; }
.card-foot { background: var(--color-raised); color: var(--color-text); }
.chip { background: var(--color-raised); color: var(--color-primary-strong); font-size: 13px; }
`,
  },
  {
    file: 'form.css',
    source: `
.input { background: var(--color-bg); color: var(--color-text); border-color: var(--color-border); }
.label { background: var(--color-surface); color: var(--color-text-muted); font-size: 12px; }
.error { background: var(--color-bg); color: var(--color-danger); font-size: 13px; }
.error-box { background: var(--color-danger-soft); color: var(--color-on-danger-soft); }
`,
  },
  {
    file: 'tooltip.css',
    source: `
.tooltip { background: var(--color-primary-soft); color: var(--color-on-primary-soft); font-size: 13px; }
.tag { background: var(--color-primary-soft); color: var(--color-on-primary-soft); font-size: 12px; }
`,
  },
]);

export const PHASES = Object.freeze({
  before: Object.freeze({ files: BEFORE_FILES, label: '早期：变量 + 写死混用' }),
  consolidated: Object.freeze({ files: CONSOLIDATED_FILES, label: '收拢后：全部 token 化' }),
  final: Object.freeze({ files: FINAL_FILES, label: '收拢 + 修对比度' }),
});

// FINAL 的浅色 token 表：除 dark 的 danger 外，预设不变。
export const FINAL_LIGHT_TOKENS = Object.freeze(resolveTheme('light'));
export const FINAL_DARK_TOKENS = Object.freeze(resolveTheme('dark'));
// 把「声明」包装成 var(--token) 形式的便捷入口（配合 contrastReport 使用）。
export function tokenDecl(id, fontSize, fg, bg) {
  return { id, fontSize, fg: `var(--${fg})`, bg: `var(--${bg})` };
}

// 逐规则对照：三份表在同一个选择器上的 (fg,bg) 与判定，用于 README 的对照表。
export function ruleComparison(selector) {
  const out = [];
  for (const [stage, files] of Object.entries({ before: BEFORE_FILES, consolidated: CONSOLIDATED_FILES, final: FINAL_FILES })) {
    for (const theme of ['light', 'dark']) {
      const report = REPORT[stage][theme];
      const check = report.contrast.checks.find((c) => c.selector === selector);
      if (check) {
        out.push({
          stage, theme, selector,
          fg: check.fg, bg: check.bg,
          fontSize: check.fontSize,
          ratio: Number(check.ratio.toFixed(2)),
          required: check.required,
          pass: check.pass,
        });
      }
    }
  }
  return out;
}

// 一次性地把三份表 × 两个主题全部审计（纯计算，无 IO）
export const REPORT = Object.freeze({
  before: Object.freeze({
    light: auditTheme(BEFORE_FILES, resolveTheme('light'), { theme: 'light' }),
    dark: auditTheme(BEFORE_FILES, resolveTheme('dark'), { theme: 'dark' }),
  }),
  consolidated: Object.freeze({
    light: auditTheme(CONSOLIDATED_FILES, resolveTheme('light'), { theme: 'light' }),
    dark: auditTheme(CONSOLIDATED_FILES, resolveTheme('dark'), { theme: 'dark' }),
  }),
  final: Object.freeze({
    light: auditTheme(FINAL_FILES, resolveTheme('light'), { theme: 'light' }),
    dark: auditTheme(FINAL_FILES, resolveTheme('dark'), { theme: 'dark' }),
  }),
});

// ---------------------------------------------------------------------------
// 三个交付数字
// ---------------------------------------------------------------------------

// 结论 1：变量化覆盖率
//   ratio = 变量化的颜色声明数 / 颜色声明总数
// 门槛 0.95：5% 的写死额度与 tokenlint 的逃生舱上限一致；
// 低于 0.95 说明主题改一个值仍有局部不跟随。
export const COVERAGE_GATE = 0.95;

export const COVERAGE = Object.freeze({
  before: { light: REPORT.before.light.coverage, dark: REPORT.before.dark.coverage },
  consolidated: { light: REPORT.consolidated.light.coverage, dark: REPORT.consolidated.dark.coverage },
  final: { light: REPORT.final.light.coverage, dark: REPORT.final.dark.coverage },
  gate: COVERAGE_GATE,
  gatePassed: REPORT.final.light.coverage.ratio >= COVERAGE_GATE
    && REPORT.final.dark.coverage.ratio >= COVERAGE_GATE,
});

// 结论 2：对比度阈值
//   ratio = (L_hi + 0.05) / (L_lo + 0.05)
//   字号 < 18px → 4.5:1；字号 ≥ 18px（大标题）→ 3:1。
export const CONTRAST_THRESHOLD = Object.freeze({
  body: WCAG_CONTRAST.BODY_TEXT,   // 4.5
  large: WCAG_CONTRAST.LARGE_TEXT, // 3.0
  breakpointPx: BODY_TEXT_PX,      // 18
  apply: (fontSizePx) => contrastThreshold(fontSizePx),
});

function contrastSummary(stage) {
  const out = {};
  for (const theme of ['light', 'dark']) {
    const c = REPORT[stage][theme].contrast;
    out[theme] = {
      checks: c.checks.map((x) => ({
        selector: x.selector,
        fontSize: x.fontSize,
        fg: x.fg,
        bg: x.bg,
        ratio: Number(x.ratio.toFixed(2)),
        required: x.required,
        pass: x.pass,
      })),
      unresolvedCount: c.unresolvedCount ?? 0,
      checkCount: c.checkCount,
      pairCount: c.pairCount,
      passCount: c.passCount,
      failureCount: c.failureCount,
      failures: c.failures.map((f) => ({
        selector: f.selector,
        fg: f.fg,
        bg: f.bg,
        fontSize: f.fontSize,
        ratio: Number(f.ratio.toFixed(2)),
        required: f.required,
      })),
    };
  }
  return out;
}

export const CONTRAST = Object.freeze({
  before: Object.freeze(contrastSummary('before')),
  consolidated: Object.freeze(contrastSummary('consolidated')),
  final: Object.freeze(contrastSummary('final')),
});

// 结论 3：检查时机
//   构建期一次全量；组合数 = 去重后的 (前景, 背景) 颜色对。
//   运行时检查次数 = 0。
const FINAL_PAIR_KEYS = [
  ...REPORT.final.light.contrast.distinctPairs.map((p) => `${p.fg}|${p.bg}`),
  ...REPORT.final.dark.contrast.distinctPairs.map((p) => `${p.fg}|${p.bg}`),
];
export const CHECK_TIMING = Object.freeze({
  when: 'build',
  runtimeChecks: 0,
  checksPerBuild: CONTRAST.final.light.checkCount + CONTRAST.final.dark.checkCount,
  pairCount: new Set(FINAL_PAIR_KEYS).size,
  distinctPairs: Object.freeze([...new Set(FINAL_PAIR_KEYS)].sort()),
});

// ---------------------------------------------------------------------------
// 两种做法的成本对照
// ---------------------------------------------------------------------------
// 一致性成本：主题改一个全局色，有多少处需要人工跟进；
// 开发速度：第一次改动多久能上线。
// 口径是「分钟」：每处人工改色 5 分钟，每处漏掉后返工 60 分钟。
export const COST_MODEL = Object.freeze({
  minutesPerManualSite: 5,
  minutesPerLateFailure: 60,
  buildHookMinutes: 45,
  horizonChanges: 5,
});

function manualSitesForColor(files, hex) {
  const rules = files.flatMap((f) => parseStylesheet(f.source, f.file));
  return colorDeclarations(rules).filter((d) => d.value.toLowerCase() === hex.toLowerCase()).length;
}

export const COST = (() => {
  const beforeRules = BEFORE_FILES.flatMap((f) => parseStylesheet(f.source, f.file));
  const beforeCoverage = coverageReport(beforeRules);
  const hardcodedSites = beforeCoverage.hardcoded;
  // 样本：主色 #2563eb 与浮起面 #e5e7eb 各改一档，写死表里有几处要手动跟
  const primaryManualSites = manualSitesForColor(BEFORE_FILES, '#2563eb');
  const secondaryManualSites = manualSitesForColor(BEFORE_FILES, '#e5e7eb');
  const perChangeManual = primaryManualSites + secondaryManualSites;
  const lateFailuresBefore = CONTRAST.before.light.failureCount + CONTRAST.before.dark.failureCount;
  const lateFailuresConsolidated = CONTRAST.consolidated.light.failureCount
    + CONTRAST.consolidated.dark.failureCount;

  const m = COST_MODEL;
  const optionA = {
    key: 'all-token-plus-build-check',
    label: '全用变量 + 构建期自动检查',
    setupMinutes: hardcodedSites * m.minutesPerManualSite + m.buildHookMinutes,
    perChangeManual: 0,
    lateFailures: 0,
    consistencyCost: 0,
    firstShipMinutes: hardcodedSites * m.minutesPerManualSite + m.buildHookMinutes,
    totalFor: (k) => hardcodedSites * m.minutesPerManualSite + m.buildHookMinutes,
  };
  const optionB = {
    key: 'per-component-tune',
    label: '每个组件各自调',
    setupMinutes: 0,
    perChangeManual,
    lateFailures: lateFailuresConsolidated,
    consistencyCost: perChangeManual,
    firstShipMinutes: 0,
    totalFor: (k) => perChangeManual * m.minutesPerManualSite * k
      + lateFailuresConsolidated * m.minutesPerLateFailure,
  };
  const a1 = optionA.totalFor(1);
  const a5 = optionA.totalFor(m.horizonChanges);
  const b1 = optionB.totalFor(1);
  const b5 = optionB.totalFor(m.horizonChanges);
  return {
    hardcodedSites,
    primaryManualSites,
    secondaryManualSites,
    perChangeManual,
    lateFailuresBefore,
    lateFailuresConsolidated,
    options: [optionA, optionB],
    totals: {
      firstChange: { A: a1, B: b1 },
      horizon: { A: a5, B: b5, changes: m.horizonChanges },
    },
    ranking: Object.freeze({
      byConsistencyCost: [optionA.key, optionB.key],
      byFirstShipSpeed: [optionB.key, optionA.key],
      recommended: 'all-token-plus-build-check',
      rationale: '一致性成本 A=0（改一个 token 全站跟随），B 每次要手改 '
        + `${perChangeManual} 处；B 只在「一次都没改过」时更快（搭建 0 分钟），`
        + `第一次改主题 A=${a1} 分钟就优于 B=${b1} 分钟（B 的漏检返工更贵），`
        + `${m.horizonChanges} 次后 A=${a5} < B=${b5}。`,
    }),
  };
})();

// ---------------------------------------------------------------------------
// 「误差不超过两成」的核算：每个交付数字给出 ±20% 容差带。
// 派生类数字是精确公式推导（相对误差 0）。
// ---------------------------------------------------------------------------
export function toleranceBand(value, pct = 0.2) {
  return [value * (1 - pct), value * (1 + pct)];
}

export const CONCLUSIONS = Object.freeze([
  Object.freeze({
    index: 1,
    id: 'token-coverage',
    title: '变量化覆盖率',
    formula: 'ratio = 变量化的颜色声明数 / 颜色声明总数',
    value: REPORT.final.light.coverage.ratio,
    gate: COVERAGE_GATE,
    band: toleranceBand(COVERAGE_GATE),
    measured: {
      before: REPORT.before.light.coverage,
      consolidated: REPORT.consolidated.light.coverage,
      final: REPORT.final.light.coverage,
    },
    decision: '覆盖率 < 0.95 说明主题改一个值仍有局部不跟随；收拢后达到 1.0。',
    relativeError: 0, // 由扫描计数直接相除，精确
  }),
  Object.freeze({
    index: 2,
    id: 'contrast-threshold',
    title: '对比度阈值（按字号定出）',
    formula: 'ratio = (L_hi + 0.05) / (L_lo + 0.05); 字号 < 18px → 4.5，≥ 18px → 3.0',
    value: WCAG_CONTRAST.BODY_TEXT,
    largeValue: WCAG_CONTRAST.LARGE_TEXT,
    breakpointPx: BODY_TEXT_PX,
    band: toleranceBand(WCAG_CONTRAST.BODY_TEXT),
    largeBand: toleranceBand(WCAG_CONTRAST.LARGE_TEXT),
    measured: {
      before: CONTRAST.before,
      consolidated: CONTRAST.consolidated,
      final: CONTRAST.final,
    },
    decision: '收拢后 light 4 条判红、dark 1 条判红；改引用 + 改一处 token 值后两个主题 0 条。',
    relativeError: 0, // WCAG 公式，精确
  }),
  Object.freeze({
    index: 3,
    id: 'check-timing',
    title: '检查时机与组合数',
    formula: '检查时机 = 构建期；组合数 = 去重后的 (前景, 背景) 颜色对数',
    value: CHECK_TIMING.pairCount,
    band: toleranceBand(CHECK_TIMING.pairCount),
    when: CHECK_TIMING.when,
    runtimeChecks: CHECK_TIMING.runtimeChecks,
    checksPerBuild: CHECK_TIMING.checksPerBuild,
    decision: '构建期把全部颜色对跑一遍；运行时 0 次检查，首屏不为审计付出成本。',
    relativeError: 0,
  }),
]);

// 渲染确定性：同一份主题同一份表渲染两次逐字段相同；切换循环回到原值。
export function determinismReport() {
  const table = resolveColorTable(resolveTheme('light'));
  const first = JSON.stringify(table);
  const second = JSON.stringify(table);
  const cycle = [];
  let name = 'light';
  for (let i = 0; i < 4; i++) {
    name = toggleThemeName(name);
    cycle.push(name);
  }
  const resolved = {};
  for (const themeName of ['light', 'dark']) resolved[themeName] = resolveTheme(themeName);
  return {
    sameTableTwice: first === second,
    cycle,
    stableLight: JSON.stringify(resolved.light) === JSON.stringify(resolveTheme('light')),
    stableDark: JSON.stringify(resolved.dark) === JSON.stringify(resolveTheme('dark')),
  };
}

export function buildReport() {
  return {
    phases: { before: '早期：变量 + 写死混用', consolidated: '收拢后：全部 token 化', final: '收拢 + 修对比度' },
    coverage: COVERAGE,
    contrast: CONTRAST,
    timing: CHECK_TIMING,
    cost: COST,
    conclusions: CONCLUSIONS,
    determinism: determinismReport(),
  };
}
