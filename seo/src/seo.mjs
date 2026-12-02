
// SEO：meta 拼装、canonical、结构化数据、去重
export function buildMeta(page) {
  const tags = [];
  if (page.title) tags.push(`<title>${esc(page.title)}</title>`);
  if (page.description) tags.push(`<meta name="description" content="${esc(page.description)}">`);
  if (page.canonical) tags.push(`<link rel="canonical" href="${esc(page.canonical)}">`);
  if (page.noindex) tags.push('<meta name="robots" content="noindex">');
  return tags.join('\n');
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

// 标题长度：超出会被搜索引擎截断，截断点由像素宽度而不是字符数决定
export function titleTooLong(title, { maxPx = 600, wideCharPx = 14, narrowCharPx = 7 } = {}) {
  let px = 0;
  for (const ch of String(title)) px += /[\u4e00-\u9fff]/.test(ch) ? wideCharPx : narrowCharPx;
  return { px, tooLong: px > maxPx };
}

// canonical 去重：带参数的 URL 要归一到无参数
export function canonicalOf(url, { keep = [] } = {}) {
  try {
    const u = new URL(url);
    const dropped = [...u.searchParams.keys()].filter((k) => !keep.includes(k));
    for (const k of dropped) u.searchParams.delete(k);
    u.hash = '';
    return { url: u.toString(), dropped };
  } catch { return { url: null, dropped: [] }; }
}

// 结构化数据：JSON-LD，必填字段缺失就拒绝
export function jsonLd(type, data, required = []) {
  const missing = required.filter((k) => data?.[k] === undefined);
  if (missing.length) return { ok: false, missing };
  return { ok: true, value: JSON.stringify({ '@context': 'https://schema.org', '@type': type, ...data }) };
}

// ---- 收录量下跌排查：空壳识别、SSR 覆盖率、canonical 规则、方案对比 ----

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// 空壳：HTTP 200 但爬虫不执行脚本就读不到正文。
// 剥掉 script/style/noscript 和标签后可见文本不足阈值即判空壳
export function isEmptyShell(html, { minTextLen = 50, mountSelectors = ['#app', '#root'] } = {}) {
  if (typeof html !== 'string' || html.length === 0) return { empty: true, reason: 'no-html', textLen: 0 };
  const visible = html
    .replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]*>/g, '')
    .replace(/\s+/g, '');
  const textLen = visible.length;
  const emptyMount = mountSelectors.some((sel) => {
    const id = escapeRe(sel.replace(/^[#.]/, ''));
    return new RegExp(`<[a-z]+[^>]*\\bid="${id}"[^>]*>\\s*</[a-z]+>`, 'i').test(html);
  });
  const empty = textLen < minTextLen;
  return { empty, textLen, reason: empty ? (emptyMount ? 'empty-mount' : 'thin-content') : null };
}

// SSR 覆盖率 = 服务端直出页面数 / 总页面数。低于阈值意味着仍有大量空壳会被抓
export function ssrCoverage(pages, { minCoverage = 0.9 } = {}) {
  const total = pages.length;
  if (!total) return { coverage: 0, ssr: 0, total: 0, pass: false };
  const ssr = pages.filter((p) => p.ssr === true).length;
  const coverage = ssr / total;
  return { coverage, ssr, total, pass: coverage >= minCoverage };
}

// 主版本判定：canonicalOf 归一化后 URL 没变才是主版本；非主版本不单独参与收录
export function canonicalState(url, opts = {}) {
  const { url: main, dropped } = canonicalOf(url, opts);
  if (main === null) return { ok: false, main: null, isMain: false, dropped };
  return { ok: true, main, isMain: main === url, dropped };
}

// 链接 rel：指向非主版本（分页/排序/筛选组合）的链接带 nofollow，阻止参数组合继续扩散
export function linkRel(href, { nofollow = false } = {}) {
  const rel = ['noopener', ...(nofollow ? ['nofollow'] : [])].join(' ');
  return `<a href="${esc(href)}" rel="${rel}">`;
}

// 一步到位：按 href 自身是否主版本决定要不要 nofollow
export function variantLink(href, opts = {}) {
  const state = canonicalState(href, opts);
  return linkRel(href, { nofollow: state.ok && !state.isMain });
}

// canonical 必须单向指向一个确定版本。互相指向或成环时搜索引擎两个都不收录
export function resolveCanonicalChain(start, canonicalMap, { maxDepth = 20 } = {}) {
  const chain = [];
  let cur = start;
  while (canonicalMap[cur]) {
    const next = canonicalMap[cur];
    if (next === cur) return { ok: false, reason: 'self', chain, canonical: null };
    if (next === start || chain.includes(next)) return { ok: false, reason: 'cycle', chain: [...chain, cur], canonical: null };
    chain.push(cur);
    cur = next;
    if (chain.length > maxDepth) return { ok: false, reason: 'too-long', chain, canonical: null };
  }
  return { ok: true, chain, canonical: cur };
}

// 检查整张 canonical 图，列出所有成环（含互相指向）的页面
export function checkCanonicalGraph(canonicalMap) {
  const bad = [];
  for (const url of Object.keys(canonicalMap)) {
    const r = resolveCanonicalChain(url, canonicalMap);
    if (!r.ok) bad.push({ url, reason: r.reason });
  }
  return { ok: bad.length === 0, bad };
}

// 单页收录判定，规则固定、无随机分支：同输入必同输出，可重放
export function indexDecision(page, canonicalMap = {}) {
  if (isEmptyShell(page.html).empty) return { decision: 'noindex', reason: 'empty-shell' };
  const chain = resolveCanonicalChain(page.url, canonicalMap);
  if (!chain.ok) return { decision: 'noindex', reason: `canonical-${chain.reason}` };
  if (chain.canonical !== page.url) return { decision: 'consolidate', canonical: chain.canonical, reason: 'non-main' };
  if (page.noindex) return { decision: 'noindex', reason: 'meta-noindex' };
  return { decision: 'index', reason: 'main-version' };
}

// 批量重放：先按 URL 排序再判定，输入顺序不同也给出完全一致的结果
export function decideAll(pages, canonicalMap = {}) {
  return [...pages]
    .sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0))
    .map((p) => ({ url: p.url, ...indexDecision(p, canonicalMap) }));
}

// 渲染方式取舍：SSR 改造大但一次到位、对动态内容友好；预渲染改造小但只对固定页面有效
export function renderStrategy({ dynamicPages = 0, fixedPages = 0, budget = 'medium' } = {}) {
  if (dynamicPages > 0 && fixedPages === 0) return { strategy: 'ssr', reason: '页面随数据变化，预渲染覆盖不了新内容' };
  if (dynamicPages === 0 && fixedPages > 0) return { strategy: 'prerender', reason: '全是固定页面，预渲染改造成本最低' };
  if (budget === 'low') return { strategy: 'prerender', reason: '预算受限：先预渲染固定页，动态页后续再 SSR' };
  return { strategy: 'ssr', reason: '动态与固定页并存，SSR 一次到位' };
}

// 方案评估：空壳率看未直出页面占比，成本按预估人日；indexedShellRate 只统计本需收录却仍是空壳的页面
export function evaluatePlan(plan, pages) {
  const total = pages.length;
  const ssrSet = new Set(plan.ssrPages);
  const shell = pages.filter((p) => !ssrSet.has(p.url)).length;
  const indexedShell = pages.filter((p) => p.needIndex && !ssrSet.has(p.url)).length;
  const coverage = total ? (total - shell) / total : 0;
  return {
    name: plan.name,
    coverage,
    shellRate: total ? shell / total : 0,
    indexedShellRate: total ? indexedShell / total : 0,
    cost: plan.costPersonDays,
    dualPath: !!plan.dualPath,
  };
}

// 方案排序：先比空壳率（事故根因），再比改造成本；都相同时按名称排序保证确定性
export function rankPlans(plans, pages) {
  return plans.map((p) => evaluatePlan(p, pages)).sort((a, b) => {
    if (a.shellRate !== b.shellRate) return a.shellRate - b.shellRate;
    if (a.cost !== b.cost) return a.cost - b.cost;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
}

// 收录恢复观察周期：按爬虫重访周期估算，默认周级重访 → 两个重访周期 + 处理延迟，取整周
export function observationWindow(revisitDays = 7, { cycles = 2, processWeeks = 2 } = {}) {
  const weeks = Math.ceil((revisitDays / 7) * cycles + processWeeks);
  return { weeks, days: weeks * 7 };
}

// 站点审计：一次算出要盯的三个数——SSR 直出覆盖率、非主版本（重复内容）占比、恢复观察周期
export function auditSite(pages, canonicalMap = {}, opts = {}) {
  const cov = ssrCoverage(pages, opts);
  const graph = checkCanonicalGraph(canonicalMap);
  const duplicateRate = pages.length ? pages.filter((p) => canonicalMap[p.url]).length / pages.length : 0;
  const win = observationWindow(opts.revisitDays);
  return {
    coverage: cov.coverage,
    coveragePass: cov.pass,
    duplicateRate,
    canonical: graph.ok ? 'single-direction' : 'has-cycle',
    canonicalBad: graph.bad,
    observeWeeks: win.weeks,
  };
}
