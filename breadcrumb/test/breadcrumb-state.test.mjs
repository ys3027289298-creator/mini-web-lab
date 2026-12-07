
// 面包屑状态继承自检：对应访谈里的四处问题与两条入口分支。
// 不改动 breadcrumb.test.mjs 里的原有 11 条用例，本文件只验证新增能力。
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  build,
  truncate,
  clickable,
  structured,
  LIST_QUERY_FIELDS,
  DEFAULT_KEY_FIELDS,
  parseUrl,
  serializeEntries,
  presentFields,
  countFilterFields,
  countStateFields,
  buildReturnHref,
  verifyReturn,
  queryEntriesEqual,
  previousFromHistory,
  sourceFromReferrer,
  resolveSourceUrl,
  detectEntry,
  withReturnHrefs,
  truncateMenu,
  buildTrail,
  measureSpellings,
  chooseSpelling,
  structuredTrail,
  escapeHtml,
  renderBreadcrumbHtml,
} from "../src/breadcrumb.mjs";

// 访谈场景的固定数据：用户当时就在“周报”目录的列表上，带着 4 个筛选、
// 停在第 4 页、每页 20 条；来源地址的路径与面包屑父层（目录表同名）一致。
const PARENT_PATH = "/files/产品库/研发中心/周报";
const LIST_QUERY = "type=doc&owner=design&tag=q3-report&updated=30d&page=4&pageSize=20";
const LIST_URL = `${PARENT_PATH}?${LIST_QUERY}`;
const DETAIL_PATH = `${PARENT_PATH}/2026-Q3周报.doc`;
const TITLES = {
  files: "文件库",
  产品库: "产品库",
  研发中心: "研发中心",
  周报: "周报",
  "2026-Q3周报.doc": "2026 Q3 周报",
};
const SEARCH_URL = `/search?q=${encodeURIComponent("预算审批")}&type=doc&page=2`;
// 修复后父层返回地址 = 目录表层级路径 + 历史来源的整套参数（即离开时那条地址）
const FULL_HREF = LIST_URL;
const KEY_HREF = `${PARENT_PATH}?type=doc&owner=design&tag=q3-report&updated=30d`;

// ---------- 原有能力不被破坏 ----------

test("原有 build/truncate/clickable/structured 行为保持不变", () => {
  assert.equal(build("/a/b/c", {}).length, 3);
  assert.equal(build("/a", { a: "首页" })[0].title, "首页");
  assert.equal(build("/a/b", {})[1].isLast, true);
  assert.equal(truncate(build("/a/b/c/d/e", {}), { max: 4 }).length, 4);
  assert.ok(truncate(build("/a/b/c/d/e", {}), { max: 4 }).some((i) => i.ellipsis));
  assert.equal(clickable(build("/a/b", {})[1]), false);
  assert.equal(clickable(build("/a/b", {})[0]), true);
  assert.equal(structured(build("/a/b", {}))[0].position, 1);
});

// ---------- URL 与参数解析 ----------

test("parseUrl 认识绝对、根相对、纯查询与空地址", () => {
  assert.equal(parseUrl("https://h.example.com/files?a=1#frag").pathname, "/files");
  assert.equal(parseUrl("https://h.example.com/files?a=1#frag").hash, "#frag");
  assert.equal(parseUrl("/files?a=1").pathname, "/files");
  assert.deepEqual(parseUrl("?q=预算").entries, [["q", "预算"]]);
  assert.deepEqual(parseUrl("").entries, []);
});

test("parseUrl 保留重复键与出现顺序，serializeEntries 可往返", () => {
  const parsed = parseUrl("/x?tag=a&tag=b&q=" + encodeURIComponent("周报"));
  assert.deepEqual(parsed.entries, [["tag", "a"], ["tag", "b"], ["q", "周报"]]);
  assert.equal(serializeEntries(parsed.entries), "tag=a&tag=b&q=%E5%91%A8%E6%8A%A5");
});

test("脏地址不会让解析抛错", () => {
  assert.doesNotThrow(() => parseUrl("http://[bad-url?x=1"));
  assert.equal(parseUrl("not-a-url?a=1").entries[0][0], "a");
});

test("parseUrl 识别 hash 路由（#/path?query）里的内部地址", () => {
  const h = parseUrl("https://app.example.com/#/files?type=doc&page=4");
  assert.equal(h.mode, "hash");
  assert.equal(h.pathname, "/files");
  assert.deepEqual(h.entries, [["type", "doc"], ["page", "4"]]);
  // 普通锚点 #section 不是路由，仍按 history 处理
  assert.equal(parseUrl("https://h.example/files?a=1#section").mode, "history");
});

test("hash 路由来源：返回地址带 # 前缀且判据同样通过（SPA 内部路由）", () => {
  const HASH_LIST = `https://app.example.com/#${PARENT_PATH}?type=doc&owner=design&page=4&pageSize=20`;
  const href = buildReturnHref(PARENT_PATH, HASH_LIST);
  assert.ok(href.startsWith("#/files/产品库/研发中心/周报?"), href);
  assert.ok(href.includes("page=4"));
  const v = verifyReturn({ sourceUrl: HASH_LIST, targetHref: href });
  assert.equal(v.ok, true);
  assert.equal(v.countFormula, "4 === 4");

  const trail = buildTrail({ path: DETAIL_PATH, titles: TITLES, sourceUrl: HASH_LIST });
  assert.ok(trail.returnUrl.startsWith("#/"));
  assert.equal(trail.verification.ok, true);
  const html = renderBreadcrumbHtml(trail);
  assert.ok(html.includes('href="#/files/产品库/研发中心/周报?type=doc&amp;owner=design&amp;page=4&amp;pageSize=20"'));
});

// ---------- 字段集合与题面算式 ----------

test("契约内状态字段计数：6 个状态字段，其中 4 个筛选字段", () => {
  assert.deepEqual(presentFields(LIST_URL), ["type", "owner", "tag", "updated", "page", "pageSize"]);
  assert.equal(countStateFields(LIST_URL), 6);
  assert.equal(countFilterFields(LIST_URL), 4);
  assert.equal(countFilterFields(LIST_URL, { kinds: ["filter"] }), 4);
});

test("接口契约外的参数（utm 等）不继承——接口收什么就带什么", () => {
  const src = LIST_URL + "&utm_source=wechat&utm_campaign=spring";
  const href = buildReturnHref(PARENT_PATH, src);
  assert.ok(href.includes("type=doc"));
  assert.ok(!href.includes("utm_"));
  assert.equal(verifyReturn({ sourceUrl: src, targetHref: href }).ok, true);
});

test("字段别名归一：keyword 视为 q", () => {
  assert.deepEqual(presentFields("/search?keyword=预算&page=2"), ["q", "page"]);
  const href = buildReturnHref("/search", "/search?keyword=预算&type=doc");
  assert.ok(href.includes("q=%E9%A2%84%E7%AE%97"));
  assert.ok(href.includes("type=doc"));
});

test("自定义契约只带契约内字段", () => {
  const href = buildReturnHref("/p", "/p?a=1&b=2&c=3", { fields: ["a", "b"], strategy: "full" });
  assert.equal(href, "/p?a=1&b=2");
});

// ---------- 两种拼法与正确性判据 ----------

test("full 拼法精确复现离开时的整套参数（题面判据 6 === 6）", () => {
  const href = buildReturnHref(PARENT_PATH, LIST_URL, { strategy: "full" });
  assert.equal(href, FULL_HREF);
  const v = verifyReturn({ sourceUrl: LIST_URL, targetHref: href });
  assert.equal(v.countFormula, "6 === 6");
  assert.equal(v.countEqual, true);
  assert.equal(v.setEqual, true);
  assert.equal(v.ok, true);
  assert.deepEqual(v.missing, []);
  assert.deepEqual(v.unexpected, []);
});

test("none 拼法复现线上 bug：只剩层级路径，字段 0 === 6，集合全丢", () => {
  const href = buildReturnHref(PARENT_PATH, LIST_URL, { strategy: "none" });
  assert.equal(href, PARENT_PATH);
  const v = verifyReturn({ sourceUrl: LIST_URL, targetHref: href });
  assert.equal(v.ok, false);
  assert.equal(v.countEqual, false);
  assert.equal(v.countFormula, "0 === 6");
  assert.deepEqual(v.missing, ["type", "owner", "tag", "updated", "page", "pageSize"]);
});

test("key 拼法只带关键筛选项：4/6 覆盖，丢 page 与 pageSize（代价可算）", () => {
  const href = buildReturnHref(PARENT_PATH, LIST_URL, { strategy: "key" });
  assert.equal(href, KEY_HREF);
  const v = verifyReturn({ sourceUrl: LIST_URL, targetHref: href });
  assert.equal(v.countEqual, false);
  assert.deepEqual(v.missing, ["page", "pageSize"]);
  assert.equal(v.ok, false);
  const m = measureSpellings(PARENT_PATH, LIST_URL);
  assert.equal(m.key.carriedFieldCount, 4);
  assert.equal(m.key.coverage, 0.6667);
  assert.equal(m.key.exact, false);
});

test("字段个数相等但字段名被换，算式通过而集合判据失败", () => {
  const swapped = `${PARENT_PATH}?type=doc&owner=design&tag=q3-report&updated=30d&page=4&sort=name`;
  const v = verifyReturn({ sourceUrl: LIST_URL, targetHref: swapped });
  assert.equal(v.sourceCount, 6);
  assert.equal(v.targetCount, 6);
  assert.equal(v.countEqual, true); // 题面算式本身会误判
  assert.equal(v.setEqual, false);
  assert.deepEqual(v.missing, ["pageSize"]);
  assert.deepEqual(v.unexpected, ["sort"]);
  assert.equal(v.ok, false);
});

test("字段名集合相同但值被改（page=1）也不算继承成功", () => {
  const tampered = FULL_HREF.replace("page=4", "page=1");
  assert.equal(queryEntriesEqual(LIST_URL, tampered), false);
  assert.equal(verifyReturn({ sourceUrl: LIST_URL, targetHref: tampered }).ok, false);
});

test("地址长度与可用性度量：none < key < full，且字节数不小于字符数", () => {
  const m = measureSpellings(PARENT_PATH, LIST_URL);
  assert.ok(m.none.length < m.key.length && m.key.length < m.full.length);
  assert.ok(m.none.bytes >= m.none.length);
  assert.equal(m.full.length, 85);
  assert.equal(m.key.length, 66);
  assert.equal(m.none.length, 18);
  assert.equal(m.full.exact, true);
  assert.equal(m.none.coverage, 0);
});

test("chooseSpelling：站内返回选 full；分享按长度预算在 full/key 间挑", () => {
  const m = measureSpellings(PARENT_PATH, LIST_URL);
  assert.equal(chooseSpelling(m).choice, "full");
  assert.equal(chooseSpelling(m, { share: true, maxLength: 2048 }).choice, "full");
  const tight = chooseSpelling(m, { share: true, maxLength: 70 });
  assert.equal(tight.choice, "key");
  assert.match(tight.reason, /page/);
  const extreme = chooseSpelling(m, { share: true, maxLength: 10 });
  assert.equal(extreme.choice, "key");
  assert.match(extreme.reason, /短链/);
});

// ---------- 来源：浏览历史上一条 / referrer ----------

test("previousFromHistory 取栈顶前一条，兼容字符串与对象条目", () => {
  assert.equal(previousFromHistory(["/list?page=4", "/detail/1"]), "/list?page=4");
  assert.equal(previousFromHistory([{ url: "/a" }, { href: "/b" }, { path: "/c" }]), "/b");
  assert.equal(previousFromHistory(["/only"]), null);
  assert.equal(previousFromHistory(null), null);
  assert.equal(previousFromHistory(["/list", "/detail"], { currentUrl: "/detail" }), "/list");
  assert.equal(previousFromHistory({ entries: ["/list", "/detail"] }), "/list");
});

test("sourceFromReferrer 兼容字符串与对象", () => {
  assert.equal(sourceFromReferrer("https://ref.example/list?page=4"), "https://ref.example/list?page=4");
  assert.equal(sourceFromReferrer({ referrer: "/search?q=x" }), "/search?q=x");
  assert.equal(sourceFromReferrer("  "), null);
  assert.equal(sourceFromReferrer(null), null);
});

test("resolveSourceUrl 优先级：显式 > 历史 > referrer", () => {
  assert.equal(resolveSourceUrl({ sourceUrl: "/explicit", history: ["/h1", "/h2"], referrer: "/r" }).url, "/explicit");
  assert.equal(resolveSourceUrl({ history: ["/list", "/detail"], referrer: "/r" }).url, "/list");
  assert.equal(resolveSourceUrl({ referrer: "/r" }).url, "/r");
  assert.deepEqual(resolveSourceUrl({}), { url: null, origin: null });
  assert.equal(resolveSourceUrl({ history: ["/list", "/detail"] }).origin, "history");
});

test("detectEntry 只认搜索路由，列表页带 q 仍是 list", () => {
  assert.equal(detectEntry("/search?q=预算"), "search");
  assert.equal(detectEntry("/search/"), "search");
  assert.equal(detectEntry("https://h.example/search?type=doc"), "search");
  assert.equal(detectEntry("/files?type=doc&q=周报"), "list");
  assert.equal(detectEntry("/files/产品库/周报?page=4"), "list");
  assert.equal(detectEntry(null), "unknown");
});

// ---------- buildTrail：列表入口分支（端到端） ----------

test("列表入口 trail：父级返回地址带全套参数且核对通过，当前层纯文字", () => {
  const trail = buildTrail({ path: DETAIL_PATH, titles: TITLES, sourceUrl: LIST_URL });
  assert.equal(trail.mode, "list");
  assert.equal(trail.sourceOrigin, "explicit");
  assert.equal(trail.returnItem.title, "周报");
  assert.equal(trail.returnUrl, FULL_HREF);
  assert.equal(trail.verification.ok, true);
  assert.equal(trail.verification.countFormula, "6 === 6");

  const current = trail.items[trail.items.length - 1];
  assert.equal(current.title, "2026 Q3 周报");
  assert.equal(current.kind, "current");
  assert.equal(current.isLast, true);
  assert.equal(current.clickable, false);
  assert.equal(current.href, null);

  // 每个可见可点层的地址都必须通过同一套集合判据
  for (const item of trail.items) {
    if (item.clickable && item.href) {
      assert.equal(verifyReturn({ sourceUrl: LIST_URL, targetHref: item.href }).ok, true,
        `层 ${item.title} 的返回地址丢状态：${item.href}`);
    }
  }
});

test("列表入口的来源可以来自历史栈或 referrer，不必另外记账", () => {
  const fromHistory = buildTrail({
    path: DETAIL_PATH, titles: TITLES,
    history: [LIST_URL, DETAIL_PATH], currentUrl: DETAIL_PATH,
  });
  assert.equal(fromHistory.sourceUrl, LIST_URL);
  assert.equal(fromHistory.sourceOrigin, "history");
  assert.equal(fromHistory.verification.ok, true);

  const fromReferrer = buildTrail({ path: DETAIL_PATH, titles: TITLES, referrer: LIST_URL });
  assert.equal(fromReferrer.sourceOrigin, "referrer");
  assert.equal(fromReferrer.returnUrl, FULL_HREF);
});

test("没有任何来源时退化为裸层级链接（直接落地详情的旧行为），不拼问号", () => {
  const trail = buildTrail({ path: "/a/b.doc", titles: {} });
  assert.equal(trail.verification.ok, true);
  assert.equal(trail.returnUrl, "/a");
  assert.ok(!trail.returnUrl.includes("?"));
});

test("withReturnHrefs 对当前层与省略标记不给链接", () => {
  const items = build("/a/b/c", {});
  const enriched = withReturnHrefs(items, LIST_URL);
  assert.equal(enriched[2].href, null);
  assert.equal(enriched[2].clickable, false);
  assert.ok(enriched[0].href.includes("page=4"));
  const marker = { ellipsis: true, items: [] };
  assert.equal(withReturnHrefs([marker], LIST_URL)[0].href, null);
});

// ---------- buildTrail：搜索入口分支 ----------

test("搜索入口 trail：显示搜索词，返回地址原样复用搜索结果完整地址", () => {
  const trail = buildTrail({ entry: "search", sourceUrl: SEARCH_URL, path: DETAIL_PATH, titles: TITLES });
  assert.equal(trail.mode, "search");
  const searchCrumb = trail.returnItem;
  assert.equal(searchCrumb.kind, "search");
  assert.equal(searchCrumb.term, "预算审批");
  assert.equal(searchCrumb.title, "搜索“预算审批”");
  assert.equal(searchCrumb.href, SEARCH_URL); // 不重新拼，完整地址直接取历史那条
  assert.equal(searchCrumb.clickable, true);
  assert.equal(trail.returnUrl, SEARCH_URL);
  assert.equal(trail.verification.ok, true);

  const current = trail.items[trail.items.length - 1];
  assert.equal(current.kind, "current");
  assert.equal(current.title, "2026 Q3 周报"); // 标题表对末段生效
  assert.equal(current.href, null);

  assert.equal(trail.items[0].kind, "home");
  assert.equal(trail.items[0].href, "/");
  // 搜索分支不产出任何目录层级项
  assert.ok(!trail.items.some((i) => i.kind === "directory"));
});

test("搜索入口可自动识别，搜索词可显式覆盖，无来源时安全降级", () => {
  const auto = buildTrail({ sourceUrl: SEARCH_URL });
  assert.equal(auto.mode, "search");
  assert.equal(auto.returnItem.title, "搜索“预算审批”");

  const override = buildTrail({ entry: "search", sourceUrl: "/search?type=doc", searchTerm: "自定义词" });
  assert.equal(override.returnItem.title, "搜索“自定义词”");

  const empty = buildTrail({ entry: "search" });
  assert.equal(empty.returnItem.href, "/search");
  assert.equal(empty.returnItem.clickable, false);
  assert.equal(empty.verification.ok, false);
});

// ---------- 省略层下拉：同样继承参数 ----------

test("truncateMenu 保留被收起的中间层，形状与 truncate 一致", () => {
  const items = build("/a/b/c/d/e", {});
  const menu = truncateMenu(items, { max: 4 });
  assert.equal(menu.visible.length, 4);
  assert.ok(menu.ellipsis.ellipsis);
  // build 产出的是累进路径：被收起的 b/c 两层地址分别是 /a/b、/a/b/c
  assert.deepEqual(menu.hidden.map((i) => i.path), ["/a/b", "/a/b/c"]);
  const short = truncateMenu(build("/a/b", {}), { max: 4 });
  assert.equal(short.ellipsis, null);
  assert.deepEqual(short.hidden, []);
});

test("深层路径的省略下拉每一项都带继承参数，且判据通过", () => {
  const trail = buildTrail({ path: "/a/b/c/d/e/f/g.doc", titles: {}, sourceUrl: LIST_URL, max: 4 });
  assert.equal(trail.items.length, 4); // 首页 + 省略号 + 父层 f + 当前 g.doc
  assert.ok(trail.ellipsis);
  assert.equal(trail.hidden.length, 5); // a..e 收进下拉
  assert.equal(trail.ellipsis.items, trail.hidden);
  for (const h of trail.hidden) {
    assert.equal(h.clickable, true);
    assert.ok(h.href.includes("page=4"), `省略项 ${h.path} 必须带分页参数`);
    assert.ok(h.href.includes("type=doc"));
    assert.equal(verifyReturn({ sourceUrl: LIST_URL, targetHref: h.href }).ok, true,
      `省略跳转 ${h.href} 丢状态`);
  }
  // 可见尾部：直接父层 f 可点，当前 g.doc 纯文字
  const tail = trail.items[trail.items.length - 1];
  assert.equal(tail.title, "g.doc");
  assert.equal(tail.clickable, false);
  assert.equal(trail.items[trail.items.length - 2].title, "f");
  assert.ok(trail.items[trail.items.length - 2].href.includes("page=4"));
});

// ---------- HTML 渲染：当前层去链接、下拉项带参、转义 ----------

test("renderBreadcrumbHtml：当前层是 span[aria-current]，锚点只属于可导航层与下拉项", () => {
  const trail = buildTrail({ path: DETAIL_PATH, titles: TITLES, sourceUrl: LIST_URL });
  const html = renderBreadcrumbHtml(trail);
  assert.ok(html.includes('<nav class="breadcrumb" aria-label="面包屑">'));
  assert.ok(html.includes('aria-current="page"'));
  assert.ok(html.includes('<span class="breadcrumb-current" aria-current="page">2026 Q3 周报</span>'));
  // 可见锚点：首页 1 + 父层周报 1 + 省略下拉 3（文件库/产品库/研发中心）= 5
  assert.equal((html.match(/<a /g) || []).length, 5);
  assert.ok(!html.includes(">2026 Q3 周报</a>"));
  // 继承参数进了属性，& 被正确转义
  assert.ok(html.includes("href=\"/files/产品库/研发中心/周报?type=doc&amp;owner=design"));
  assert.ok(html.includes("&amp;page=4&amp;pageSize=20"));
  // 省略下拉结构与其中的带参链接
  assert.ok(html.includes('<ul class="breadcrumb-menu">'));
  assert.ok(html.includes('href="/files/产品库/研发中心?type=doc&amp;'));
  // 层间分隔符数量 = 可见层数 - 1 = 3
  assert.equal((html.match(/class="breadcrumb-separator"/g) || []).length, 3);
});

test("renderBreadcrumbHtml：搜索分支渲染搜索词与完整搜索地址", () => {
  const trail = buildTrail({ entry: "search", sourceUrl: SEARCH_URL, path: DETAIL_PATH, titles: TITLES });
  const html = renderBreadcrumbHtml(trail);
  assert.ok(html.includes("搜索“预算审批”"));
  assert.ok(html.includes(`href="${escapeHtml(SEARCH_URL)}"`)); // 属性里 & 被转义为 &amp;
  assert.ok(html.includes('aria-current="page">2026 Q3 周报<'));
});

test("renderBreadcrumbHtml 转义标题里的 HTML，不产生可执行注入", () => {
  const evil = { items: [{ title: "<script>alert(1)</script>", isLast: true, kind: "current" }] };
  const html = renderBreadcrumbHtml(evil);
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(!html.includes("<script>alert(1)</script>"));
  assert.equal(escapeHtml('a&b<c>d"e'), "a&amp;b&lt;c&gt;d&quot;e");
});

test("renderBreadcrumbHtml 接受裸 items 数组", () => {
  const html = renderBreadcrumbHtml([{ title: "首页", path: "/", href: "/", clickable: true }]);
  assert.ok(html.includes('<a class="breadcrumb-link" href="/">首页</a>'));
});

// ---------- 结构化数据 ----------

test("structuredTrail 的 position 连续，item 使用补全后的 href", () => {
  const trail = buildTrail({ path: DETAIL_PATH, titles: TITLES, sourceUrl: LIST_URL });
  const data = structuredTrail(trail);
  assert.equal(data.length, trail.items.filter((i) => !i.ellipsis).length);
  data.forEach((d, idx) => assert.equal(d.position, idx + 1));
  const home = data[0];
  assert.equal(home.name, "首页");
  assert.ok(home.item.startsWith("/?type=doc"));
  const current = data[data.length - 1];
  assert.equal(current.name, "2026 Q3 周报");
  assert.equal(current.item, DETAIL_PATH); // 当前层无 href，回退到层级 path
});

// ---------- 题面端到端判据：41 秒事故的修复核对 ----------

test("端到端：旧拼法字段数不等 → 新拼法字段集合相等；搜索与省略分支同判据", () => {
  // 离开列表页时的字段个数（题面算式的左值）
  const departedCount = countStateFields(LIST_URL);
  assert.equal(departedCount, 6);

  // 旧客户端：把 build 出来的父级 path 原样当链接，不做补全
  const oldCrumbs = build(DETAIL_PATH, TITLES);
  const oldParentPath = oldCrumbs[oldCrumbs.length - 2].path;
  const oldVerdict = verifyReturn({ sourceUrl: LIST_URL, targetHref: oldParentPath });
  assert.equal(countStateFields(oldParentPath), 0);
  assert.equal(oldVerdict.countEqual, false); // 这就是“回到第一页、筛选没了”的地址根因

  // 修复后的列表面包屑
  const fixed = buildTrail({ path: DETAIL_PATH, titles: TITLES, sourceUrl: LIST_URL });
  assert.equal(countStateFields(fixed.returnUrl), departedCount); // 算式：个数相等
  assert.equal(fixed.verification.ok, true);                        // 强判据：集合相等且值原样

  // 搜索入口：面包屑显示搜索词，返回地址就是那条搜索结果地址
  const search = buildTrail({ entry: "search", sourceUrl: SEARCH_URL });
  assert.equal(countStateFields(search.returnUrl), countStateFields(SEARCH_URL));
  assert.equal(search.verification.ok, true);
  assert.ok(search.returnItem.title.includes("预算审批"));

  // 省略层：下拉里每一跳都满足同一算式
  const deep = buildTrail({ path: "/a/b/c/d/e/f/g.doc", sourceUrl: LIST_URL, max: 4 });
  for (const h of deep.hidden) {
    assert.equal(countStateFields(h.href), departedCount);
    assert.equal(verifyReturn({ sourceUrl: LIST_URL, targetHref: h.href }).ok, true);
  }

  // 默认关键项表是契约筛选字段的子集，且默认策略是 full 而不是 key
  assert.deepEqual(DEFAULT_KEY_FIELDS, ["q", "type", "owner", "tag", "updated"]);
  assert.ok(LIST_QUERY_FIELDS.some((f) => f.key === "page" && f.kind === "page"));
});
