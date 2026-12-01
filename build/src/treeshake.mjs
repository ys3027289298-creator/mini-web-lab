
// 体积取舍：通配导出检测、组件引用扫描、漏检率上界、阈值判定、方案并排比较
//
// 口径约定：
// - 引用分为 static（名字是字面量，构建期能检查）与 dynamic（名字运行时才算得出）。
// - 上界 = 动态引用数 / 总引用数，等于把所有动态引用都当成漏检，这是保守估计。
// - 判据 baseThreshold 默认一成：上界「超过」才算失败，正好等于不算。
// - 放宽只对「能被静态枚举的动态引用」成立：比如 permissions 常量表、路由表里的键，
//   静态检查可以把候选集合全查一遍，这部分不该记成漏检。真正运行时才定下来的组件名
//   （按权限拼出来、来自接口返回）仍然是漏检，不能靠放宽阈值抹掉。
// - 每次扫描的结果按 (文件, 行, 列, kind, site, name) 排序去重，输入顺序不影响清单。

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function lineStarts(source) {
  const starts = [0];
  for (let i = 0; i < source.length; i++) if (source[i] === '\n') starts.push(i + 1);
  return starts;
}

function locate(starts, index) {
  let lo = 0, hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= index) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo + 1, column: index - starts[lo] + 1 };
}

function normalizeSources(sources) {
  if (!Array.isArray(sources)) throw new TypeError('sources 需要数组');
  return sources.map((s) => {
    if (!s || typeof s.path !== 'string' || typeof s.source !== 'string') {
      throw new TypeError('每个源文件需要 { path, source } 且都是字符串');
    }
    return s;
  });
}

function sortRefs(refs) {
  const seen = new Set();
  return refs
    .filter((r) => {
      const key = [r.file, r.line, r.column, r.kind, r.site, r.name].join('\0');
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) =>
      cmp(a.file, b.file) || a.line - b.line || a.column - b.column ||
      cmp(a.kind, b.kind) || cmp(a.site, b.site) || cmp(a.name, b.name));
}

// 入口文件里的 export * from './components' —— 打包器无法判断哪些组件真被用到。
// export * as ns from 同样把整个模块挂成命名空间，一并标出来。
const WILDCARD_EXPORT = /^[ \t]*export\s+\*\s*(?:as\s+[A-Za-z_$][\w$]*\s*)?from\s*['"]([^'"]+)['"]/gm;

export function findWildcardExports(sources) {
  const out = [];
  for (const { path: file, source } of normalizeSources(sources)) {
    const starts = lineStarts(source);
    for (const m of source.matchAll(WILDCARD_EXPORT)) {
      const { line, column } = locate(starts, m.index + m[0].search(/\S/));
      out.push({ file, line, column, form: /\*\s+as\b/.test(m[0]) ? 'namespace' : 'star', target: m[1] });
    }
  }
  return out.sort((a, b) =>
    cmp(a.file, b.file) || a.line - b.line || a.column - b.column || cmp(a.target, b.target) || cmp(a.form, b.form));
}

const IMPORT_FROM = /^[ \t]*import\s+(?!type\b)([^'";]*?)\s+from\s*['"]([^'"]+)['"]/gm;
const DYNAMIC_IMPORT = /\bimport\s*\(\s*([^()]*?)\s*\)/g;
const IDENTIFIER_ACCESS = /\b([A-Za-z_$][\w$]*)\s*\[\s*([^\]\n]+?)\s*\]/g;
const RESOLVE_COMPONENT = /(?<!function\s)\bresolveComponent\s*\(\s*([^()\n]*?)\s*\)/g;
const IS_BINDING = /<component\b[^>\n]*?\s:is\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const COMPONENT_TAG = /(?<![\w$])<([A-Z][\w.]*)(?=[\s/>])/g;

const LITERAL = /^(['"`])([^'"`$]*)\1$/;

function literalValue(raw) {
  const m = LITERAL.exec(raw.trim());
  return m ? m[2] : null;
}

function importClauseNames(clause) {
  const names = [];
  let rest = clause.trim();
  const braces = /\{([\s\S]*)\}/.exec(rest);
  if (braces) {
    for (const part of braces[1].split(',')) {
      const p = part.trim().replace(/^type\s+/, '');
      if (!p) continue;
      const [orig, alias] = p.split(/\s+as\s+/).map((s) => s.trim());
      if (!orig) continue;
      names.push(orig === 'default' && alias ? alias : orig);
    }
    rest = rest.slice(0, braces.index).trim();
  }
  rest = rest.replace(/^,|,$/g, '').trim();
  const ns = /^\*\s+as\s+([A-Za-z_$][\w$]*)/.exec(rest);
  if (ns) names.push(`* as ${ns[1]}`);
  else if (/^[A-Za-z_$][\w$]*$/.test(rest)) names.push(rest);
  return names;
}

// importFrom 用来把分母限定在「组件库的导入」上：不传的话每个 import 都算引用，
// 混进工具函数会让上界偏低。registry 用来认自己的注册表命名（默认 components / componentMap）。
export function scanReferences(sources, { importFrom, registry = /[Cc]omponents?$/ } = {}) {
  if (importFrom != null && !(importFrom instanceof RegExp) && typeof importFrom !== 'function') {
    throw new TypeError('importFrom 需要正则或函数');
  }
  if (!(registry instanceof RegExp)) throw new TypeError('registry 需要正则');
  const refs = [];
  for (const { path: file, source } of normalizeSources(sources)) {
    const starts = lineStarts(source);
    const add = (index, kind, site, name) => {
      const { line, column } = locate(starts, index);
      refs.push({ file, line, column, kind, site, name });
    };

    for (const m of source.matchAll(IMPORT_FROM)) {
      const spec = m[2];
      const chosen = importFrom == null ? true
        : importFrom instanceof RegExp ? importFrom.test(spec) : importFrom(spec);
      if (!chosen) continue;
      const at = m.index + m[0].search(/\S/);
      for (const name of importClauseNames(m[1])) add(at, 'static', 'import', name);
    }

    for (const m of source.matchAll(DYNAMIC_IMPORT)) {
      const raw = m[1].trim();
      if (
        raw.startsWith('{') ||                       // import.meta 之类
        /^(?:'[^']*'|"[^"]*"|`[^`$]*`)$/.test(raw)   // 字面量模块路径，不是组件名
      ) continue;
      add(m.index, 'dynamic', 'dynamic-import', raw);
    }

    for (const m of source.matchAll(IDENTIFIER_ACCESS)) {
      // 只认组件注册表，数组下标不算组件引用
      if (!registry.test(m[1])) continue;
      const raw = m[2].trim();
      const lit = literalValue(raw);
      if (lit != null) add(m.index, 'static', 'access', lit);
      else add(m.index, 'dynamic', 'access', raw);
    }

    for (const m of source.matchAll(RESOLVE_COMPONENT)) {
      const raw = m[1].trim();
      if (!raw) continue;
      const lit = literalValue(raw);
      if (lit != null) add(m.index, 'static', 'resolve', lit);
      else add(m.index, 'dynamic', 'resolve', raw);
    }

    for (const m of source.matchAll(IS_BINDING)) {
      const raw = (m[1] ?? m[2] ?? '').trim();
      const lit = literalValue(raw);
      if (lit != null) add(m.index, 'static', 'is', lit);
      else add(m.index, 'dynamic', 'is', raw);
    }

    for (const m of source.matchAll(COMPONENT_TAG)) {
      if (m[1] === 'Component') continue;           // Vue 的动态组件占位符，本身不是组件名
      add(m.index, 'static', 'tag', m[1]);
    }
  }
  return sortRefs(refs);
}

export function leakAnalysis(refs, { resolvable = [] } = {}) {
  if (!Array.isArray(refs)) throw new TypeError('refs 需要 scanReferences 的结果');
  const resolvableSet = resolvable instanceof Set ? resolvable : new Set(resolvable);
  const total = refs.length;
  const dynamic = refs.filter((r) => r.kind === 'dynamic');
  const dynamicCount = dynamic.length;
  const resolvableDynamic = dynamic.filter((r) => resolvableSet.has(r.name)).length;
  const dynamicShare = total ? dynamicCount / total : 0;
  const adjustedRate = total ? (dynamicCount - resolvableDynamic) / total : 0;
  return {
    total,
    staticCount: total - dynamicCount,
    dynamicCount,
    dynamicShare,
    resolvableDynamic,
    resolvableShare: dynamicCount ? resolvableDynamic / dynamicCount : 0,
    upperRate: dynamicShare,   // 上界公式与动态占比同值：它把每个动态引用都算成漏检
    adjustedRate,              // 扣掉可静态枚举的动态引用后的漏检率
    dynamicRefs: dynamic.map((r) => ({ file: r.file, line: r.line, name: r.name, site: r.site })),
  };
}

export function judgeLeak(analysis, { baseThreshold = 0.1 } = {}) {
  if (
    !analysis || !Number.isFinite(analysis.upperRate) || !Number.isFinite(analysis.adjustedRate) ||
    !Number.isFinite(analysis.dynamicShare) || !Number.isFinite(analysis.resolvableShare)
  ) throw new TypeError('judgeLeak 需要 leakAnalysis 的结果或等价的比率字段');
  if (!Number.isFinite(baseThreshold) || baseThreshold < 0 || baseThreshold > 1) {
    throw new RangeError('baseThreshold 应在 0..1');
  }
  const { total, upperRate, adjustedRate, dynamicShare, resolvableShare } = analysis;
  // 把可枚举的动态引用从分母里让出来，等价于把上界阈值放大 1/(1-r)
  const rawThreshold = resolvableShare >= 1 ? Infinity : baseThreshold / (1 - resolvableShare);
  const equivalentThreshold = Math.min(1, rawThreshold);
  const ok = adjustedRate <= baseThreshold;
  return {
    ok,
    baseThreshold,
    equivalentThreshold,
    thresholdCapped: rawThreshold > 1,
    upperRate,
    adjustedRate,
    dynamicShare,
    resolvableShare,
    // 上界本身超过预算时，数字已被动态引用主导，光看阈值不够，必须人工过一遍动态清单
    needsAudit: dynamicShare > baseThreshold,
    verdict: !ok ? 'fail' : total === 0 ? 'empty' : resolvableShare > 0 ? 'ok-relaxed' : 'ok',
  };
}

function planAnalysis(plan) {
  if (plan.refs !== undefined) return leakAnalysis(plan.refs, { resolvable: plan.resolvable ?? [] });
  if (plan.analysis !== undefined) return plan.analysis;
  const rate = plan.leakRate;
  return {
    total: null, staticCount: null, dynamicCount: 0, dynamicShare: 0,
    resolvableDynamic: 0, resolvableShare: 0, upperRate: rate, adjustedRate: rate,
    dynamicRefs: [],
  };
}

export function comparePlans(plans, { baseThreshold = 0.1, priority = ['buildMs', 'leakRate'] } = {}) {
  if (!Array.isArray(plans) || plans.length === 0) throw new TypeError('plans 需要非空数组');
  const keys = ['buildMs', 'leakRate'];
  if (
    !Array.isArray(priority) || priority.length !== 2 ||
    keys.some((k) => !priority.includes(k)) || priority[0] === priority[1]
  ) throw new TypeError("priority 需要 ['buildMs','leakRate'] 的排列");
  const seen = new Set();
  const evaluated = plans.map((plan) => {
    if (!plan || typeof plan.name !== 'string' || !plan.name.trim()) {
      throw new TypeError('每个方案需要非空字符串 name');
    }
    if (seen.has(plan.name)) throw new TypeError(`方案名重复: ${plan.name}`);
    seen.add(plan.name);
    if (!Number.isFinite(plan.buildMs) || plan.buildMs < 0) {
      throw new RangeError(`${plan.name}: buildMs 需要非负数`);
    }
    const shapes = [plan.refs, plan.analysis, plan.leakRate].filter((x) => x !== undefined).length;
    if (shapes !== 1) throw new TypeError(`${plan.name}: refs / analysis / leakRate 三选一`);
    if (plan.leakRate !== undefined) {
      if (!Number.isFinite(plan.leakRate) || plan.leakRate < 0 || plan.leakRate > 1) {
        throw new RangeError(`${plan.name}: leakRate 应在 0..1`);
      }
    }
    if (plan.refs !== undefined && !Array.isArray(plan.refs)) {
      throw new TypeError(`${plan.name}: refs 需要数组`);
    }
    const analysis = planAnalysis(plan);
    const judgement = judgeLeak(analysis, { baseThreshold });
    return { name: plan.name, buildMs: plan.buildMs, analysis, judgement, qualified: judgement.ok };
  });

  const field = { buildMs: (p) => p.buildMs, leakRate: (p) => p.analysis.adjustedRate };
  const [first, second] = priority.map((k) => field[k]);
  const ranked = [...evaluated].sort((a, b) =>
    Number(b.qualified) - Number(a.qualified) ||
    first(a) - first(b) ||
    second(a) - second(b) ||
    cmp(a.name, b.name));

  const qualified = ranked.filter((p) => p.qualified);
  const pareto = qualified.filter((p) => !qualified.some((q) =>
    q.name !== p.name &&
    q.buildMs <= p.buildMs &&
    q.analysis.adjustedRate <= p.analysis.adjustedRate &&
    (q.buildMs < p.buildMs || q.analysis.adjustedRate < p.analysis.adjustedRate)));

  return {
    chosen: qualified.length ? qualified[0].name : null,
    tradeoff: pareto.length > 1,
    pareto: pareto.map((p) => p.name),
    qualified: qualified.map((p) => p.name),
    ranked: ranked.map((p) => ({
      name: p.name,
      buildMs: p.buildMs,
      upperRate: p.analysis.upperRate,
      leakRate: p.analysis.adjustedRate,
      dynamicShare: p.analysis.dynamicShare,
      threshold: p.judgement.equivalentThreshold,
      ok: p.judgement.ok,
      verdict: p.judgement.verdict,
    })),
  };
}
