// breadcrumb 状态继承 · 访谈场景回放与验收冒烟
// 运行：node breadcrumb/demo.mjs   （从仓库任意目录运行均可）
// 它用题面里的固定场景数据，把“旧拼法 vs 新拼法 / 两种入口 / 省略层 /
// 两种拼法的可用性与地址长度”全部真算一遍，任一不变量不成立就以非零码退出。
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  build,
  buildTrail,
  verifyReturn,
  measureSpellings,
  chooseSpelling,
  previousFromHistory,
  resolveSourceUrl,
  renderBreadcrumbHtml,
  countStateFields,
  countFilterFields,
} from "./src/breadcrumb.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const artifactsDir = join(here, "..", "artifacts");

const line = "─".repeat(72);
const out = [];
const log = (...args) => {
  const text = args.map((a) => (typeof a === "object" ? JSON.stringify(a, null, 0) : String(a))).join(" ");
  out.push(text);
  console.log(text);
};

// 题面给定的访谈事实（不是本脚本实测的耗时；代码只核算地址正确性与长度）
const INTERVIEW = {
  observedSeconds: 41,
  refindSeconds: 38,
  reselectedFilters: 4,
  reflippedPages: 4,
};

// 场景一：从“周报”目录列表点进文件详情前，列表的完整地址
// （4 个筛选 + 第 4 页 + 每页 20；路径与面包屑父层同名，来自目录表）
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
// 场景二：从搜索结果直接进详情（没有目录层级）
const SEARCH_URL = `/search?q=${encodeURIComponent("预算审批")}&type=doc&page=2`;
// 场景三：目录名太长，中间几层收成三个点；来源是该深层目录的列表地址
const DEEP_PARENT_PATH = "/files/首页/产品中心/研发平台/基础架构/存储组/周报/2026";
const DEEP_PATH = `${DEEP_PARENT_PATH}/Q3周报.doc`;
const DEEP_LIST_URL = `${DEEP_PARENT_PATH}?${LIST_QUERY}`;
const DEEP_TITLES = {
  files: "文件库",
  首页: "首页",
  产品中心: "产品中心",
  研发平台: "研发平台",
  基础架构: "基础架构",
  存储组: "存储组",
  周报: "周报",
  2026: "2026",
  "Q3周报.doc": "Q3 周报",
};

const acceptance = {};

log("breadcrumb 状态继承 · 访谈场景回放");
log(line);
log(`题面事实：单次往返 ${INTERVIEW.observedSeconds}s，其中重新找到文件 ${INTERVIEW.refindSeconds}s；`
  + `重新选 ${INTERVIEW.reselectedFilters} 个筛选、翻 ${INTERVIEW.reflippedPages} 页。`);
log("根因：返回地址只拼了层级路径，没带离开列表时的参数。");
log("");

// ---------- 1. 旧拼法（事故复现） ----------
log("【1】旧客户端：把 build() 的父级 path 原样渲染成链接");
const oldCrumbs = build(DETAIL_PATH, TITLES);
const oldParent = oldCrumbs[oldCrumbs.length - 2];
const oldVerdict = verifyReturn({ sourceUrl: LIST_URL, targetHref: oldParent.path });
log(`  父层标题：${oldParent.title}；旧 href：${oldParent.path}`);
log(`  算式核对：返回地址字段数 ${oldVerdict.targetCount} === 离开时 ${oldVerdict.sourceCount} ? ${oldVerdict.countFormula}`);
log(`  丢失字段：${oldVerdict.missing.join("、") || "无"}；集合判据 ok=${oldVerdict.ok}`);
acceptance.oldBugReproduced = !oldVerdict.ok && oldVerdict.countFormula === "0 === 6";
assert.ok(acceptance.oldBugReproduced, "旧拼法必须被核对出状态全丢");
log("  => 复现了“列表回到第一页、筛选清空、搜索框空”的地址根因。");
log("");

// ---------- 2. 新拼法（列表入口） ----------
log("【2】修复后 · 列表入口：buildTrail 继承历史上一条的完整参数");
const trail = buildTrail({ path: DETAIL_PATH, titles: TITLES, sourceUrl: LIST_URL });
log(`  来源解析：origin=${trail.sourceOrigin}，sourceUrl=${trail.sourceUrl}`);
log(`  上一层：${trail.returnItem.title} -> ${trail.returnUrl}`);
log(`  算式核对：${trail.verification.countFormula}；集合相等=${trail.verification.setEqual}；ok=${trail.verification.ok}`);
log(`  可见面包屑：${trail.items.map((i) => (i.ellipsis ? `…(下拉${i.items.length}项)` : i.title + (i.href ? "↗" : "·文字"))).join(" / ")}`);
acceptance.listFixed = trail.verification.ok && trail.verification.countFormula === "6 === 6";
assert.ok(acceptance.listFixed, "列表入口返回地址必须通过集合判据");
const currentItem = trail.items[trail.items.length - 1];
acceptance.currentIsText = currentItem.kind === "current" && currentItem.href === null && currentItem.isLast === true;
assert.ok(acceptance.currentIsText, "当前层必须是纯文字");
log(`  当前层“${currentItem.title}”渲染为文字（无 href、aria-current=page）：${acceptance.currentIsText}`);
log("");

// ---------- 3. 两种拼法的可用性与地址长度 ----------
log("【3】两种拼法各算一次可用性与地址长度（目标=直接父层“周报”）");
const metrics = measureSpellings(PARENT_PATH, LIST_URL);
log("  拼法     字符长度  UTF8字节  携带/离开字段  覆盖率   集合判据  丢失字段");
for (const name of ["full", "key", "none"]) {
  const m = metrics[name];
  log(`  ${name.padEnd(5)}  ${String(m.length).padStart(6)}   ${String(m.bytes).padStart(7)}   `
    + `${m.carriedFieldCount}/${m.sourceFieldCount}            ${String(m.coverage).padEnd(7)}  `
    + `${String(m.exact).padEnd(6)}  ${m.missing.join(",") || "—"}`);
  log(`         href: ${m.href}`);
}
const choiceApp = chooseSpelling(metrics);
const choiceShareOk = chooseSpelling(metrics, { share: true, maxLength: 2048 });
const choiceShareTight = chooseSpelling(metrics, { share: true, maxLength: 70 });
log(`  站内面包屑选择：${choiceApp.choice}（${choiceApp.reason}）`);
log(`  分享且预算 2048：${choiceShareOk.choice}（${choiceShareOk.reason}）`);
log(`  分享且预算 70  ：${choiceShareTight.choice}（${choiceShareTight.reason}）`);
acceptance.fullExact = metrics.full.exact === true && metrics.full.carriedFieldCount === 6;
acceptance.keyTradesState = metrics.key.exact === false && metrics.key.missing.includes("page") && metrics.key.missing.includes("pageSize");
acceptance.lengthOrder = metrics.none.length < metrics.key.length && metrics.key.length < metrics.full.length;
acceptance.choiceRules = choiceApp.choice === "full" && choiceShareOk.choice === "full" && choiceShareTight.choice === "key";
assert.ok(acceptance.fullExact && acceptance.keyTradesState && acceptance.lengthOrder && acceptance.choiceRules);
log("  => 结论：面包屑返回用 full（判据要求集合相等）；key 是“分享短地址”的备选，");
log("     长度更短但明确丢 page/pageSize，是否接受由分享场景的长度预算决定。");
log("");

// ---------- 4. 历史来源 ----------
log("【4】参数来源：浏览历史里的上一条地址，直接取，不另记");
const hist = previousFromHistory([LIST_URL, DETAIL_PATH]);
const resolved = resolveSourceUrl({ history: [LIST_URL, DETAIL_PATH], currentUrl: DETAIL_PATH });
log(`  历史栈 [列表, 详情] 的上一条：${hist}`);
log(`  resolveSourceUrl -> origin=${resolved.origin}, url=${resolved.url}`);
acceptance.historySource = hist === LIST_URL && resolved.url === LIST_URL && resolved.origin === "history";
assert.ok(acceptance.historySource);
log("");

// ---------- 5. 搜索入口分支 ----------
log("【5】搜索入口：没有层级路径，面包屑显示搜索词，返回地址=历史那条搜索地址");
const searchTrail = buildTrail({ entry: "search", sourceUrl: SEARCH_URL, path: DETAIL_PATH, titles: TITLES });
for (const i of searchTrail.items) log(`  ${i.kind.padEnd(7)} ${i.title} -> ${i.href ?? "(文字)"}`);
log(`  搜索词：${searchTrail.returnItem.term}；核对 ok=${searchTrail.verification.ok}；算式 ${searchTrail.verification.countFormula}`);
acceptance.searchBranch = searchTrail.mode === "search"
  && searchTrail.returnItem.title.includes("预算审批")
  && searchTrail.returnUrl === SEARCH_URL
  && searchTrail.verification.ok === true
  && searchTrail.items.at(-1).kind === "current";
assert.ok(acceptance.searchBranch);
log("");

// ---------- 6. 省略层下拉 ----------
log("【6】省略层：三个点下拉里的每一项同样继承参数");
const deepTrail = buildTrail({ path: DEEP_PATH, titles: DEEP_TITLES, sourceUrl: DEEP_LIST_URL, max: 4 });
log(`  来源列表：${DEEP_LIST_URL}`);
log(`  可见层：${deepTrail.items.map((i) => (i.ellipsis ? "…" : i.title)).join(" / ")}`);
log(`  下拉收起 ${deepTrail.hidden.length} 层：`);
for (const h of deepTrail.hidden) {
  const v = verifyReturn({ sourceUrl: DEEP_LIST_URL, targetHref: h.href });
  log(`    ${h.title.padEnd(6)} -> ${h.href}`);
  log(`           字段算式 ${v.countFormula}，ok=${v.ok}`);
}
acceptance.ellipsisInherit = deepTrail.hidden.length === 7 // 首页 + 9 段路径共 10 层，max4 留首页/省略号/末两层，收起中间 7 层
  && deepTrail.hidden.every((h) => verifyReturn({ sourceUrl: DEEP_LIST_URL, targetHref: h.href }).ok);
assert.ok(acceptance.ellipsisInherit);
log("");

// ---------- 7. 渲染产物 ----------
log("【7】客户端渲染（修复后）：当前层是 span[aria-current]，链接全部带参");
const html = renderBreadcrumbHtml(trail);
const searchHtml = renderBreadcrumbHtml(searchTrail);
log("  列表 trail HTML（前 420 字符）：");
log("  " + html.slice(0, 420).replace(/></g, ">\n  <"));
log("  搜索 trail HTML：" + searchHtml);
acceptance.htmlCurrentText = html.includes('aria-current="page">2026 Q3 周报</span>');
acceptance.htmlLinksCarryParams = html.includes("&amp;page=4&amp;pageSize=20") && html.includes("breadcrumb-menu");
acceptance.htmlSearchTerm = searchHtml.includes("搜索“预算审批”") && searchHtml.includes(encodeURIComponent("预算审批"));
assert.ok(acceptance.htmlCurrentText && acceptance.htmlLinksCarryParams && acceptance.htmlSearchTerm);
log("");

// ---------- 8. 题面算式对照汇总 ----------
log("【8】判据汇总（题面算式：返回地址筛选字段个数 == 离开列表页时字段个数）");
log(`  离开列表页：状态字段 ${countStateFields(LIST_URL)} 个（其中 filter/search 筛选字段 ${countFilterFields(LIST_URL)} 个）`);
log(`  旧父层地址：状态字段 ${countStateFields(oldParent.path)} 个 -> 不等，事故成立`);
log(`  新父层地址：状态字段 ${countStateFields(trail.returnUrl)} 个 -> 相等且集合一致`);
log(`  搜索返回地址：状态字段 ${countStateFields(searchTrail.returnUrl)} 个 == 来源 ${countStateFields(SEARCH_URL)} 个`);
log(line);
log("验收全部通过：" + Object.entries(acceptance).map(([k, v]) => `${k}=${v}`).join(", "));

// ---------- 写出 conclusions 产物（供交付评审核对，数字均为本脚本实算） ----------
mkdirSync(artifactsDir, { recursive: true });
const conclusions = {
  taskUid: "reczz28iVXkdtL8U",
  module: "breadcrumb",
  generatedAt: new Date().toISOString(),
  node: process.version,
  interviewFacts: INTERVIEW,
  criterion: "返回地址携带的契约字段集合必须等于离开列表页时的集合；字段个数相等是算式、集合相等是强判据",
  scenarios: {
    listEntry: {
      sourceUrl: LIST_URL,
      departedStateFields: countStateFields(LIST_URL),
      departedFilterFields: countFilterFields(LIST_URL),
      oldParentHref: oldParent.path,
      oldVerdict: oldVerdict,
      fixedReturnUrl: trail.returnUrl,
      fixedVerdict: trail.verification,
      visibleTitles: trail.items.map((i) => i.title),
      hiddenCount: trail.hidden.length,
      spellings: metrics,
      choices: {
        inApp: choiceApp.choice,
        shareBudget2048: choiceShareOk.choice,
        shareBudget70: choiceShareTight.choice,
      },
    },
    searchEntry: {
      sourceUrl: SEARCH_URL,
      term: searchTrail.returnItem.term,
      returnUrl: searchTrail.returnUrl,
      verdict: searchTrail.verification,
      items: searchTrail.items.map((i) => ({ kind: i.kind, title: i.title, href: i.href ?? null })),
    },
    ellipsis: {
      max: 4,
      sourceUrl: DEEP_LIST_URL,
      hidden: deepTrail.hidden.map((h) => ({ title: h.title, path: h.path, href: h.href, ok: verifyReturn({ sourceUrl: DEEP_LIST_URL, targetHref: h.href }).ok })),
    },
  },
  acceptance,
};
writeFileSync(join(artifactsDir, "breadcrumb-conclusions.json"), JSON.stringify(conclusions, null, 2) + "\n", "utf8");
log(`\n结论已写入 ${join(artifactsDir, "breadcrumb-conclusions.json")}`);
