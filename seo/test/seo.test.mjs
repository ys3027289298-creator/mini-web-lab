
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMeta, titleTooLong, canonicalOf, jsonLd,
  isEmptyShell, ssrCoverage, canonicalState, linkRel, variantLink,
  resolveCanonicalChain, checkCanonicalGraph, indexDecision, decideAll,
  renderStrategy, evaluatePlan, rankPlans, observationWindow, auditSite,
} from '../src/seo.mjs';

test('拼 title', () => {
  assert.ok(buildMeta({ title: 'a' }).includes('<title>a</title>'));
});
test('拼 description', () => {
  assert.ok(buildMeta({ description: 'd' }).includes('name="description"'));
});
test('拼 canonical', () => {
  assert.ok(buildMeta({ canonical: 'https://a.com' }).includes('rel="canonical"'));
});
test('noindex', () => {
  assert.ok(buildMeta({ noindex: true }).includes('noindex'));
});
test('转义尖括号', () => {
  assert.ok(!buildMeta({ title: '<script>' }).includes('<script>'));
});

test('短标题不超长', () => {
  assert.equal(titleTooLong('abc').tooLong, false);
});
test('中文按宽字符算', () => {
  const r = titleTooLong('一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十');
  assert.ok(r.px > 300);
});
test('超长标题被标记', () => {
  assert.equal(titleTooLong('a'.repeat(200)).tooLong, true);
});

test('canonical 去参数', () => {
  const r = canonicalOf('https://a.com/x?utm=1&id=2');
  assert.ok(!r.url.includes('utm'));
});
test('保留白名单参数', () => {
  assert.ok(canonicalOf('https://a.com/x?id=2&utm=1', { keep: ['id'] }).url.includes('id=2'));
});
test('去掉 hash', () => {
  assert.ok(!canonicalOf('https://a.com/x#top').url.includes('#'));
});
test('非法 url 返回 null', () => {
  assert.equal(canonicalOf('not a url').url, null);
});

test('JSON-LD 生成', () => {
  const r = jsonLd('Article', { headline: 'a' }, ['headline']);
  assert.equal(r.ok, true);
  assert.ok(r.value.includes('schema.org'));
});
test('缺必填报错', () => {
  assert.deepEqual(jsonLd('Article', {}, ['headline']).missing, ['headline']);
});

// ---- 收录量下跌排查 ----

// 事故场景的固定夹具：7 个页面，含空壳、正常 CSR、SSR、重复参数组合、canonical 成环
const shellHtml = '<html><body><div id="app"></div><script src="/main.js"></script></body></html>';
const csrHtml = '<html><body><div id="app"><p>这是一段足够长的正文内容，用来证明页面不是空壳，爬虫不执行脚本也读得到，而且长度超过默认的五十字阈值。</p></div></body></html>';
const pages = [
  { url: 'https://a.com/p/1', html: shellHtml, ssr: true, needIndex: true },
  { url: 'https://a.com/p/2', html: shellHtml, ssr: true, needIndex: true },
  { url: 'https://a.com/p/3', html: shellHtml, ssr: true, needIndex: true },
  { url: 'https://a.com/p/4', html: shellHtml, ssr: false, needIndex: true },
  { url: 'https://a.com/list', html: csrHtml, ssr: false, needIndex: true },
  { url: 'https://a.com/list?page=2', html: csrHtml, ssr: false, needIndex: true },
  { url: 'https://a.com/list?sort=price', html: csrHtml, ssr: false, needIndex: true },
];

test('空壳：挂载点为空且没有可见文本', () => {
  const r = isEmptyShell(shellHtml);
  assert.equal(r.empty, true);
  assert.equal(r.reason, 'empty-mount');
});
test('有正文的页面不是空壳', () => {
  assert.equal(isEmptyShell(csrHtml).empty, false);
});
test('剥掉脚本后再判断文本长度', () => {
  const html = '<div><script>var long = "' + 'x'.repeat(500) + '";</script><span>短</span></div>';
  assert.equal(isEmptyShell(html).empty, true);
});
test('空字符串和非字符串按空壳处理', () => {
  assert.equal(isEmptyShell('').reason, 'no-html');
  assert.equal(isEmptyShell(null).empty, true);
});

test('SSR 覆盖率 = 直出页面数 / 总页面数', () => {
  const r = ssrCoverage(pages);
  assert.equal(r.ssr, 3);
  assert.equal(r.total, 7);
  assert.ok(Math.abs(r.coverage - 3 / 7) < 1e-9);
});
test('覆盖率低于阈值不通过', () => {
  assert.equal(ssrCoverage(pages, { minCoverage: 0.9 }).pass, false);
  assert.equal(ssrCoverage(pages.map((p) => ({ ...p, ssr: true })), { minCoverage: 0.9 }).pass, true);
});

test('主版本：归一化后 URL 不变', () => {
  assert.equal(canonicalState('https://a.com/list').isMain, true);
  const v = canonicalState('https://a.com/list?page=2');
  assert.equal(v.isMain, false);
  assert.equal(v.main, 'https://a.com/list');
  assert.deepEqual(v.dropped, ['page']);
});
test('白名单参数保留时仍是主版本', () => {
  assert.equal(canonicalState('https://a.com/p?id=1', { keep: ['id'] }).isMain, true);
});

test('指向非主版本的链接带 nofollow', () => {
  assert.ok(variantLink('https://a.com/list?page=2').includes('rel="noopener nofollow"'));
});
test('主版本链接不带 nofollow 但保留 noopener', () => {
  const tag = variantLink('https://a.com/list');
  assert.ok(tag.includes('rel="noopener"'));
  assert.ok(!tag.includes('nofollow'));
});
test('href 做 HTML 转义', () => {
  assert.ok(!linkRel('https://a.com/x?a=1&b=2', { nofollow: true }).includes('&b'));
});

test('canonical 链收敛到确定主版本', () => {
  const map = {
    'https://a.com/list?page=2': 'https://a.com/list',
    'https://a.com/list?sort=price': 'https://a.com/list',
  };
  const r = resolveCanonicalChain('https://a.com/list?page=2', map);
  assert.equal(r.ok, true);
  assert.equal(r.canonical, 'https://a.com/list');
});
test('canonical 互相指向：两个版本都判定不可收录', () => {
  const map = { 'https://a.com/x': 'https://a.com/y', 'https://a.com/y': 'https://a.com/x' };
  const g = checkCanonicalGraph(map);
  assert.equal(g.ok, false);
  assert.equal(g.bad.length, 2);
  assert.ok(g.bad.every((b) => b.reason === 'cycle'));
  assert.equal(resolveCanonicalChain('https://a.com/x', map).canonical, null);
});
test('自指 canonical 也判失败', () => {
  assert.equal(resolveCanonicalChain('https://a.com/z', { 'https://a.com/z': 'https://a.com/z' }).reason, 'self');
});

test('收录判定：空壳直接 noindex', () => {
  assert.equal(indexDecision(pages[0], {}).reason, 'empty-shell');
});
test('收录判定：非主版本归并到 canonical 主版本', () => {
  const map = { 'https://a.com/list?page=2': 'https://a.com/list' };
  const r = indexDecision(pages[5], map);
  assert.equal(r.decision, 'consolidate');
  assert.equal(r.canonical, 'https://a.com/list');
});
test('收录判定：成环页面 noindex', () => {
  const map = {
    'https://a.com/list?page=2': 'https://a.com/list?sort=price',
    'https://a.com/list?sort=price': 'https://a.com/list?page=2',
  };
  assert.equal(indexDecision(pages[5], map).decision, 'noindex');
});
test('收录判定：主版本正常收录', () => {
  assert.equal(indexDecision(pages[4], {}).decision, 'index');
  assert.equal(indexDecision({ ...pages[4], noindex: true }, {}).reason, 'meta-noindex');
});
test('同一批 URL 重放两次给出同样的收录判定，且与输入顺序无关', () => {
  const map = {
    'https://a.com/list?page=2': 'https://a.com/list',
    'https://a.com/list?sort=price': 'https://a.com/list',
  };
  const first = decideAll(pages, map);
  const second = decideAll([...pages].reverse(), map);
  assert.deepEqual(second, first);
  // 再跑一次确认无内部状态
  assert.deepEqual(decideAll(pages, map), first);
  assert.deepEqual(first.map((r) => r.url), [...pages.map((p) => p.url)].sort());
});

test('纯动态页面选 SSR：预渲染对新内容无能为力', () => {
  assert.equal(renderStrategy({ dynamicPages: 100, fixedPages: 0 }).strategy, 'ssr');
});
test('纯固定页面选预渲染：改造小', () => {
  assert.equal(renderStrategy({ dynamicPages: 0, fixedPages: 50 }).strategy, 'prerender');
});
test('低预算下混合站点先上预渲染', () => {
  assert.equal(renderStrategy({ dynamicPages: 10, fixedPages: 40, budget: 'low' }).strategy, 'prerender');
  assert.equal(renderStrategy({ dynamicPages: 10, fixedPages: 40, budget: 'medium' }).strategy, 'ssr');
});

const planFull = { name: '全站 SSR', ssrPages: pages.map((p) => p.url), costPersonDays: 30 };
const planTargeted = {
  name: '仅需收录页 SSR',
  ssrPages: pages.filter((p) => p.needIndex).slice(0, 4).map((p) => p.url),
  costPersonDays: 12,
  dualPath: true,
};
test('方案评估：全站 SSR 空壳率为零但成本高', () => {
  const r = evaluatePlan(planFull, pages);
  assert.equal(r.shellRate, 0);
  assert.equal(r.coverage, 1);
  assert.equal(r.cost, 30);
});
test('方案评估：精准 SSR 仍有空壳且带双路径标记', () => {
  const r = evaluatePlan(planTargeted, pages);
  assert.equal(r.shellRate, 3 / 7);
  assert.equal(r.indexedShellRate, 3 / 7);
  assert.equal(r.dualPath, true);
});
test('方案按空壳率优先、成本次之排序', () => {
  const ranked = rankPlans([planTargeted, planFull], pages);
  assert.equal(ranked[0].name, '全站 SSR');
  // 空壳率相同时成本低的排前面
  const cheap = { name: '省', ssrPages: [], costPersonDays: 1 };
  const expensive = { name: '贵', ssrPages: [], costPersonDays: 9 };
  assert.equal(rankPlans([expensive, cheap], pages)[0].name, '省');
});

test('观察周期：默认 7 天重访 → 4 周', () => {
  assert.equal(observationWindow().weeks, 4);
  assert.equal(observationWindow(14).weeks, 6);
});

test('审计三个数：覆盖率、重复内容占比、观察周期，对照手算值误差不超过两成', () => {
  const canonicalMap = {
    'https://a.com/list?page=2': 'https://a.com/list',
    'https://a.com/list?sort=price': 'https://a.com/list',
    'https://a.com/p/1': 'https://a.com/p/2',
    'https://a.com/p/2': 'https://a.com/p/1',
  };
  const a = auditSite(pages, canonicalMap);
  // 手算基准
  const expected = { coverage: 3 / 7, duplicateRate: 4 / 7, observeWeeks: 4 };
  const within20pct = (got, want) => Math.abs(got - want) / want <= 0.2;
  assert.ok(within20pct(a.coverage, expected.coverage));
  assert.ok(within20pct(a.duplicateRate, expected.duplicateRate));
  assert.ok(within20pct(a.observeWeeks, expected.observeWeeks));
  // 精确值本身也要对
  assert.ok(Math.abs(a.coverage - expected.coverage) < 1e-9);
  assert.ok(Math.abs(a.duplicateRate - expected.duplicateRate) < 1e-9);
  assert.equal(a.observeWeeks, 4);
});
test('审计能识别成环并报告无环时的单向状态', () => {
  const cyclic = auditSite(pages, { 'https://a.com/p/1': 'https://a.com/p/2', 'https://a.com/p/2': 'https://a.com/p/1' });
  assert.equal(cyclic.canonical, 'has-cycle');
  assert.equal(cyclic.canonicalBad.length, 2);
  const clean = auditSite(pages, { 'https://a.com/list?page=2': 'https://a.com/list' });
  assert.equal(clean.canonical, 'single-direction');
});
