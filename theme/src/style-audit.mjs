
// 样式审计：从「写死十六进制」到「全部走 token」，再对收拢后的组合做对比度检查。
//
// 三个量都是可复算的：
//   1. 变量化覆盖率 = 变量化的颜色声明数 / 颜色声明总数；
//   2. 对比度阈值按字号定出（<18px 要 4.5:1，≥18px 要 3:1）；
//   3. 检查时机固定在构建期，组合数 = 去重后的（前景, 背景）颜色对数量。
//
// 本模块只做字符串解析与纯函数计算，不读文件、不碰时钟；同一份样式表
// 与同一份 token 表审计两次，得到逐字段相同的报告。

import { contrast, contrastThreshold, resolveVar } from './theme.mjs';

// 会被当成「样式色值」的属性。border 系列只参与覆盖率，不参与对比度配对。
const COLOR_PROP_RE = /^(color|background|background-color|border|border-color|border-top-color|border-bottom-color|outline-color|fill|stroke|box-shadow)$/;

const HEX_RE = /^#[0-9a-f]{3,8}$/i;
const FUNC_RE = /^(rgb|rgba|hsl|hsla|color)\(/i;
const VAR_RE = /^var\(--[\w-]+\)$/;

export function isColorValue(value) {
  const v = String(value ?? '').trim();
  return HEX_RE.test(v) || FUNC_RE.test(v) || VAR_RE.test(v);
}

export function isTokenReference(value) {
  return VAR_RE.test(String(value ?? '').trim());
}

// 最小 CSS 解析：选择器 + 声明。自定义属性（--x）是 token 定义，不算「样式」。
export function parseStylesheet(source, file = '<inline>') {
  const stripped = String(source ?? '').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [];
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let match;
  while ((match = ruleRe.exec(stripped))) {
    const selector = match[1].trim().replace(/\s+/g, ' ');
    if (!selector) continue;
    const declarations = [];
    for (const part of match[2].split(';')) {
      const at = part.indexOf(':');
      if (at < 0) continue;
      const prop = part.slice(0, at).trim();
      const value = part.slice(at + 1).trim().replace(/\s*!important$/, '');
      if (!prop || !value) continue;
      declarations.push({ prop, value });
    }
    rules.push({ file, selector, declarations });
  }
  return rules;
}

export function declarationsOf(rules) {
  return rules.flatMap((r) => r.declarations.map((d) => ({ ...d, file: r.file, selector: r.selector })));
}

// 全部颜色声明（含 border 等只影响一致性的属性）
export function colorDeclarations(rules) {
  return declarationsOf(rules).filter(
    (d) => !d.prop.startsWith('--') && COLOR_PROP_RE.test(d.prop) && isColorValue(d.value),
  );
}

// 覆盖率：变量化声明 / 颜色声明总数。分母只算真正的色值声明，
// 不含字号、间距等与主题无关的行，避免覆盖率被稀释。
export function coverageReport(rules) {
  const decls = colorDeclarations(rules);
  const hardcoded = decls.filter((d) => !isTokenReference(d.value));
  const tokenized = decls.length - hardcoded.length;
  return {
    total: decls.length,
    tokenized,
    hardcoded: hardcoded.length,
    ratio: decls.length === 0 ? 1 : tokenized / decls.length,
    hardcodedSites: hardcoded.map((d) => ({ file: d.file, selector: d.selector, prop: d.prop, value: d.value })),
    sitesByFile: Object.fromEntries(
      [...new Set(decls.map((d) => d.file))].sort().map((file) => {
        const mine = decls.filter((d) => d.file === file);
        const t = mine.filter((d) => isTokenReference(d.value)).length;
        return [file, { total: mine.length, tokenized: t, ratio: mine.length ? t / mine.length : 1 }];
      }),
    ),
  };
}

// 每个 token 被哪些声明引用（用于「改一个值会影响多少处」的一致性成本）。
export function tokenSiteCounts(rules) {
  const map = new Map();
  for (const d of colorDeclarations(rules)) {
    const m = /^var\(--([\w-]+)\)$/.exec(d.value.trim());
    if (!m) continue;
    if (!map.has(m[1])) map.set(m[1], []);
    map.get(m[1]).push({ file: d.file, selector: d.selector, prop: d.prop });
  }
  return map;
}

// 一条规则的前景/背景：优先用同一条规则里的 background；
// 没有就落到页面默认背景（color-bg）。字号缺失按 16px（正文）。
export function rulePair(rule, tokens, { defaultBg = 'color-bg' } = {}) {
  const decl = {};
  for (const d of rule.declarations) decl[d.prop] = d.value;
  const fgRaw = decl.color;
  if (!fgRaw) return null;
  const bgRaw = decl.background ?? decl['background-color'] ?? `var(--${defaultBg})`;
  const fontSize = parseFloat(decl['font-size']);
  const px = Number.isFinite(fontSize) ? fontSize : 16;
  const fg = resolveVar(tokens, fgRaw);
  const bg = resolveVar(tokens, bgRaw);
  // token 表里没有 / 断链时 resolveVar 原样返回 var(--x)，不是一个色值；
  // 这种规则没法在构建期判定，单独标为 unresolved（不算通过，也不算失败）。
  const unresolved = !isColorValue(fg) || !isColorValue(bg)
    || (isTokenReference(fg) || isTokenReference(bg));
  if (unresolved) {
    return {
      file: rule.file,
      selector: rule.selector,
      fontSize: px,
      fgRaw,
      bgRaw,
      fg,
      bg,
      ratio: -1,
      required: contrastThreshold(px),
      pass: false,
      unresolved: true,
    };
  }
  const ratio = contrast(fg, bg);
  const required = contrastThreshold(px);
  return {
    file: rule.file,
    selector: rule.selector,
    fontSize: px,
    fgRaw,
    bgRaw,
    fg,
    bg,
    ratio,
    required,
    pass: ratio > 0 && required !== null && ratio >= required,
    unresolved: false,
  };
}

// 对比度矩阵：遍历样式表里每一条有前景色的规则。
// distinctPairs 就是题面说的「颜色对的数量」——同一 (fg,bg) 只算一次。
export function contrastReport(rules, tokens, opts = {}) {
  const checked = rules.map((r) => rulePair(r, tokens, opts)).filter(Boolean);
  const unresolved = checked.filter((c) => c.unresolved);
  const resolved = checked.filter((c) => !c.unresolved);
  const seen = new Map();
  for (const c of resolved) {
    const key = `${c.fg}|${c.bg}`;
    if (!seen.has(key)) seen.set(key, { fg: c.fg, bg: c.bg, required: c.required });
  }
  const failures = resolved.filter((c) => !c.pass);
  return {
    checks: checked,
    checkCount: checked.length,
    unresolved,
    unresolvedCount: unresolved.length,
    distinctPairs: [...seen.values()].sort((a, b) => (a.fg < b.fg ? -1 : a.fg > b.fg ? 1 : a.bg < b.bg ? -1 : 1)),
    pairCount: seen.size,
    failures,
    failureCount: failures.length,
    passCount: resolved.length - failures.length,
  };
}

// 渲染：把声明里的 var() 全部解成最终色值。纯函数，不回写 token 表。
export function renderStyles(rules, tokens) {
  return rules.map((rule) => ({
    file: rule.file,
    selector: rule.selector,
    values: Object.fromEntries(rule.declarations.map((d) => [d.prop, resolveVar(tokens, d.value)])),
  }));
}

export function renderTwiceEqual(rules, tokens) {
  const a = JSON.stringify(renderStyles(rules, tokens));
  const b = JSON.stringify(renderStyles(rules, tokens));
  return a === b;
}

// 一次审计：覆盖率 + 对比度 + 确定性。主题名只用于标注。
export function auditTheme(files, tokens, { theme = 'light', defaultBg = 'color-bg' } = {}) {
  const rules = files.flatMap((f) => parseStylesheet(f.source, f.file));
  const coverage = coverageReport(rules);
  const contrastMatrix = contrastReport(rules, tokens, { defaultBg });
  return {
    theme,
    coverage: {
      total: coverage.total,
      tokenized: coverage.tokenized,
      hardcoded: coverage.hardcoded,
      ratio: coverage.ratio,
      sitesByFile: coverage.sitesByFile,
    },
    contrast: {
      checkCount: contrastMatrix.checkCount,
      pairCount: contrastMatrix.pairCount,
      passCount: contrastMatrix.passCount,
      failureCount: contrastMatrix.failureCount,
      unresolvedCount: contrastMatrix.unresolvedCount,
      failures: contrastMatrix.failures,
      distinctPairs: contrastMatrix.distinctPairs,
      checks: contrastMatrix.checks,
    },
    deterministic: renderTwiceEqual(rules, tokens),
  };
}
