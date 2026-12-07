
// 面包屑：路径拆分、截断、末项不可点、与路由匹配
export function build(path, titles) {
  const parts = String(path ?? "").split("/").filter(Boolean);
  const out = [];
  let acc = "";
  for (const p of parts) {
    acc += "/" + p;
    out.push({ path: acc, title: titles[p] ?? p, isLast: false });
  }
  if (out.length) out[out.length - 1].isLast = true;
  return out;
}

// 截断：层级太深时只留首项、省略号、末两项
export function truncate(items, { max = 4 } = {}) {
  if (items.length <= max) return items;
  return [items[0], { ellipsis: true }, ...items.slice(-(max - 2))];
}

// 可点击：末项代表当前页，不该再链到自己
export function clickable(item) {
  return !item.isLast && !item.ellipsis;
}

// 结构化数据：面包屑要给搜索引擎一份带层级的标记
export function structured(items) {
  return items.filter((i) => !i.ellipsis).map((i, idx) => ({
    "@type": "ListItem",
    position: idx + 1,
    name: i.title,
    item: i.path,
  }));
}

// ============================================================================
// 返回状态继承
//
// 访谈里的事故：详情页面包屑的返回地址是“拼”出来的，只拼了目录层级路径，
// 没带进入详情之前列表页的筛选 / 分页 / 搜索状态，所以一点“上一级”就回到
// 第一页、筛选清空。修法不是另外记一份状态，而是取浏览历史里上一条的完整
// 地址（列表页 / 搜索结果页的地址），把它的查询参数按列表查询接口的契约
// 原样继承到每一层面包屑链接上。
//
// 两条入口分支：
//   list   从目录列表点进详情 —— 层级路径成立，每层 crumb 都继承来源参数；
//   search 从搜索结果直接进详情 —— 没有层级路径，面包屑显示搜索词，返回地址
//          直接复用历史里那条搜索结果地址（不再拼路径）。
// ============================================================================

// 列表查询接口收的参数契约：参数怎么组合由这个接口定出，接口收什么就带什么。
// kind 用来区分题面算式里的“筛选字段”与分页 / 搜索 / 排序字段。
export const LIST_QUERY_FIELDS = Object.freeze([
  Object.freeze({ key: "q", keyAlias: ["keyword", "kw"], kind: "search", label: "搜索词" }),
  Object.freeze({ key: "type", kind: "filter", label: "文件类型" }),
  Object.freeze({ key: "owner", kind: "filter", label: "所有者" }),
  Object.freeze({ key: "tag", kind: "filter", label: "标签" }),
  Object.freeze({ key: "updated", kind: "filter", label: "更新时间" }),
  Object.freeze({ key: "page", kind: "page", label: "页码" }),
  Object.freeze({ key: "pageSize", kind: "size", label: "每页条数" }),
  Object.freeze({ key: "sort", kind: "sort", label: "排序方式" }),
]);

// 关键项拼法默认只保留决定“结果集是哪一批”的搜索词与筛选条件；
// page / pageSize / sort 属于位置与展示，舍掉能换更短的地址，但会丢
// “翻到第四页”这类位置状态——这正是两种拼法的代价差。
export const DEFAULT_KEY_FIELDS = Object.freeze(["q", "type", "owner", "tag", "updated"]);

// 搜索结果页的路由特征：从这里进来的详情没有目录层级可拼。
export const SEARCH_ROUTE_PATHS = Object.freeze(["/search"]);
export const SEARCH_KEYS = Object.freeze(["q", "keyword", "kw"]);

const URL_BASE = "http://breadcrumb.local";

// 识别 hash 路由（#/path?query）。hash 路由里的那段才是 SPA 内部地址，
// 外层 origin 与外层 query 不属于路由状态。
function matchHashRoute(raw) {
  const hashAt = raw.indexOf("#");
  if (hashAt < 0) return null;
  const hash = raw.slice(hashAt);
  if (!hash.startsWith("#/")) return null;
  return { hash, route: hash.slice(1) || "/" };
}

// 把任意形式的地址（绝对 URL、协议相对、根相对、hash 路由、纯查询、脏字符串）
// 拆成 pathname + 有序 query 条目 + hash。query 条目保留重复键与出现顺序。
export function parseUrl(input) {
  const raw = String(input ?? "");
  if (!raw.trim()) return { href: "", pathname: "/", search: "", hash: "", entries: [], mode: "history" };
  const hashRoute = matchHashRoute(raw);
  if (hashRoute) {
    const inner = parseHistoryRoute(hashRoute.route);
    return {
      href: raw,
      pathname: inner.pathname,
      search: inner.search,
      hash: hashRoute.hash,
      entries: inner.entries,
      mode: "hash",
    };
  }
  const parsed = parseHistoryRoute(raw);
  return { href: raw, ...parsed, mode: "history" };
}

// 用 URL 解析普通（history 模式）地址；构造失败时手工拆 query 兜底
function parseHistoryRoute(raw) {
  let u = null;
  try {
    if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) u = new URL(raw);
    else if (raw.startsWith("//")) u = new URL(raw, URL_BASE);
    else u = new URL(raw, URL_BASE);
  } catch {
    u = null;
  }
  if (u) {
    return {
      pathname: u.pathname || "/",
      search: u.search,
      hash: u.hash,
      entries: [...u.searchParams.entries()],
    };
  }
  const hashAt = raw.indexOf("#");
  const noHash = hashAt >= 0 ? raw.slice(0, hashAt) : raw;
  const hash = hashAt >= 0 ? raw.slice(hashAt) : "";
  const qAt = noHash.indexOf("?");
  const pathPart = qAt >= 0 ? noHash.slice(0, qAt) : noHash;
  const queryPart = qAt >= 0 ? noHash.slice(qAt + 1) : "";
  return {
    pathname: pathPart || "/",
    search: queryPart ? "?" + queryPart : "",
    hash,
    entries: parseQueryString(queryPart),
  };
}

// 解析 query 串为 [key, value] 有序条目，容忍重复键与 + 号编码
export function parseQueryString(query) {
  const out = [];
  for (const pair of String(query ?? "").split("&")) {
    if (!pair) continue;
    const eq = pair.indexOf("=");
    const rawKey = eq >= 0 ? pair.slice(0, eq) : pair;
    const rawVal = eq >= 0 ? pair.slice(eq + 1) : "";
    out.push([safeDecode(rawKey), safeDecode(rawVal)]);
  }
  return out;
}

function safeDecode(s) {
  try {
    return decodeURIComponent(String(s).replace(/\+/g, "%20"));
  } catch {
    return String(s);
  }
}

// 序列化条目；中文等字符按 UTF-8 百分号编码，产出的地址可被服务端原样解析
export function serializeEntries(entries) {
  return (entries ?? [])
    .filter(([k]) => k !== undefined && k !== null && k !== "")
    .map(([k, v]) => `${encodeURIComponent(String(k))}=${encodeURIComponent(String(v ?? ""))}`)
    .join("&");
}

// 字段契约可以传 schema（对象数组）或纯 key 数组
export function fieldContract(fields = LIST_QUERY_FIELDS) {
  const list = fields ?? LIST_QUERY_FIELDS;
  const keySet = new Set();
  const kindOf = new Map();
  const aliases = new Map();
  for (const f of list) {
    if (typeof f === "string") {
      keySet.add(f);
      kindOf.set(f, null);
    } else {
      keySet.add(f.key);
      kindOf.set(f.key, f.kind ?? null);
      for (const a of f.keyAlias ?? []) aliases.set(a, f.key);
    }
  }
  return { keySet, kindOf, aliases };
}

// 取地址里属于接口契约、且符合 kind 过滤的字段名（按出现顺序去重）。
// 别名（如 keyword -> q）归一到契约主字段，避免同一状态被算成两个字段。
export function presentFields(url, { fields = LIST_QUERY_FIELDS, kinds = null } = {}) {
  const { entries } = parseUrl(url);
  const { keySet, kindOf, aliases } = fieldContract(fields);
  const seen = new Set();
  const keys = [];
  for (const [rawKey] of entries) {
    const key = aliases.get(rawKey) ?? rawKey;
    if (!keySet.has(key)) continue;
    const kind = kindOf.get(key);
    if (kinds && !kinds.includes(kind)) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    keys.push(key);
  }
  return keys;
}

// 题面算式的字面实现：地址里带的筛选字段个数。
// 默认把搜索词与 filter 类都算作“筛选条件”；只要 filter 类可传 kinds:["filter"]。
export function countFilterFields(url, options = {}) {
  const { kinds = ["filter", "search"], ...rest } = options;
  return presentFields(url, { ...rest, kinds }).length;
}

// 离开列表页时那一套状态字段的个数（接口契约内的全部字段）
export function countStateFields(url, options = {}) {
  return presentFields(url, options).length;
}

// 归一化 crumb 路径：必须以 / 开头，去掉结尾斜杠（根除外）
export function normalizeCrumbPath(targetPath) {
  let p = String(targetPath ?? "").trim();
  if (!p) return "/";
  if (!p.startsWith("/")) p = "/" + p;
  if (p.length > 1 && p.endsWith("/")) p = p.slice(0, -1);
  return p;
}

// 取出地址里属于接口契约的条目，并把别名归一到契约主字段
// （keyword/kw -> q），返回 [canonicalKey, value] 有序列表（保留重复键）。
function contractEntries(sourceUrl, fields) {
  const { entries } = parseUrl(sourceUrl);
  const { keySet, aliases } = fieldContract(fields);
  const out = [];
  for (const [rawKey, value] of entries) {
    const key = aliases.get(rawKey) ?? rawKey;
    if (keySet.has(key)) out.push([key, value]);
  }
  return out;
}

// 从来源地址取出要继承的参数条目：
//   full —— 接口契约内、来源里出现的全部条目（保留重复键与顺序，接口收什么带什么）；
//   key  —— 只保留 keyFields 这一组关键项（地址更短，但会丢其余状态）；
//   none —— 不继承（旧的“只拼层级路径”拼法，保留它用于回归对照）。
export function inheritedEntries(sourceUrl, {
  fields = LIST_QUERY_FIELDS,
  strategy = "full",
  keyFields = DEFAULT_KEY_FIELDS,
} = {}) {
  if (!sourceUrl || strategy === "none") return [];
  const contracted = contractEntries(sourceUrl, fields);
  if (strategy === "key") {
    const allow = new Set(keyFields ?? DEFAULT_KEY_FIELDS);
    return contracted.filter(([k]) => allow.has(k));
  }
  return contracted;
}

// 把“层级路径（面包屑拼出来的地址）”与“来源列表的参数”拼成返回地址。
// 路径取当前层的累计层级，查询串取历史上一条——两者各有来源，不再凭空丢参。
// 来源是 hash 路由（#/path?query）时，产出的地址也带 # 前缀；可用 hashMode 强制。
export function buildReturnHref(targetPath, sourceUrl, options = {}) {
  const path = normalizeCrumbPath(targetPath);
  const qs = serializeEntries(inheritedEntries(sourceUrl, options));
  const route = qs ? `${path}?${qs}` : path;
  const asHash = options.hashMode
    ?? (sourceUrl ? parseUrl(sourceUrl).mode === "hash" : false);
  return asHash ? `#${route}` : route;
}

// 核对两边契约内查询条目的键值与顺序是否一致（继承必须原样，不能只保字段名）
export function queryEntriesEqual(sourceUrl, targetHref, { fields = LIST_QUERY_FIELDS } = {}) {
  const a = contractEntries(sourceUrl, fields);
  const b = contractEntries(targetHref, fields);
  return a.length === b.length && a.every(([k, v], i) => b[i][0] === k && b[i][1] === v);
}

// 返回地址正确性判据的核对：
// 强判据是筛选字段集合相等（missing / unexpected 都为空、键值原样）；
// 题面给的算式“字段个数相等”是必要不充分条件——个数相同但字段名换了也算错，
// 所以同时返回 countEqual 与 setEqual，便于评审按算式核对。
export function verifyReturn({ sourceUrl, targetHref, fields = LIST_QUERY_FIELDS } = {}) {
  const sourceFields = presentFields(sourceUrl, { fields });
  const targetFields = presentFields(targetHref, { fields });
  const sourceSet = new Set(sourceFields);
  const targetSet = new Set(targetFields);
  const missing = sourceFields.filter((k) => !targetSet.has(k));
  const unexpected = targetFields.filter((k) => !sourceSet.has(k));
  const sourceCount = sourceFields.length;
  const targetCount = targetFields.length;
  const setEqual = missing.length === 0 && unexpected.length === 0;
  return {
    ok: setEqual && queryEntriesEqual(sourceUrl, targetHref, { fields }),
    setEqual,
    countEqual: sourceCount === targetCount,
    countFormula: `${targetCount} === ${sourceCount}`,
    sourceFields,
    targetFields,
    sourceCount,
    targetCount,
    missing,
    unexpected,
  };
}

// 浏览历史里的“上一条地址”。history 可以是 URL 字符串数组（旧→新），
// 也可以是 { entries: [...] } / { stack: [...] }，条目可以是字符串或 { url/href/path }。
// 当前详情通常在栈顶，上一条即倒数第二个；给了 currentUrl 就按它定位前一条。
export function previousFromHistory(history, { currentUrl = null } = {}) {
  const list = Array.isArray(history)
    ? history
    : history?.entries ?? history?.stack ?? history?.history ?? [];
  const urls = (Array.isArray(list) ? list : [])
    .map((e) => (typeof e === "string" ? e : e?.url ?? e?.href ?? e?.path ?? null))
    .filter(Boolean);
  if (!urls.length) return null;
  if (currentUrl) {
    const idx = urls.lastIndexOf(currentUrl);
    if (idx > 0) return urls[idx - 1];
  }
  return urls.length >= 2 ? urls[urls.length - 2] : null;
}

// document.referrer 形态的来源地址（从列表 / 搜索页点进来时浏览器会带上）
export function sourceFromReferrer(referrer) {
  const url = typeof referrer === "string" ? referrer : referrer?.referrer ?? referrer?.url ?? null;
  return url && String(url).trim() ? String(url) : null;
}

// 统一的来源解析：显式传入 > 路由历史栈上一条 > document.referrer。
// 返回 { url, origin }；都没有时 url 为 null（直接落地的详情，只能回首页）。
export function resolveSourceUrl({ sourceUrl = null, history = null, referrer = null, currentUrl = null } = {}) {
  if (sourceUrl && String(sourceUrl).trim()) return { url: String(sourceUrl), origin: "explicit" };
  const fromHistory = previousFromHistory(history, { currentUrl });
  if (fromHistory) return { url: fromHistory, origin: "history" };
  const fromReferrer = sourceFromReferrer(referrer);
  if (fromReferrer) return { url: fromReferrer, origin: "referrer" };
  return { url: null, origin: null };
}

// 入口分类：命中搜索结果路由才算 search；列表页自己的搜索框也带 q，
// 所以不能只凭 q 判搜索入口。调用方也可以直接传 entry 覆盖自动判断。
export function detectEntry(sourceUrl, { searchPaths = SEARCH_ROUTE_PATHS } = {}) {
  if (!sourceUrl) return "unknown";
  const { pathname } = parseUrl(sourceUrl);
  const norm = pathname.replace(/\/+$/, "") || "/";
  const hit = searchPaths.some((p) => {
    const pn = p.replace(/\/+$/, "") || "/";
    return norm === pn || norm.startsWith(pn + "/");
  });
  return hit ? "search" : "list";
}

// 给 build() 产出的层级项补 href：可导航的目录层拼继承参数，
// 当前层（isLast / kind==="current"）与省略标记本身不给链接，只留文字。
export function withReturnHrefs(items, sourceUrl, options = {}) {
  return (items ?? []).map((item) => {
    if (item.ellipsis) return { ...item, href: null, clickable: false };
    const isCurrent = item.isLast === true || item.kind === "current";
    if (isCurrent) return { ...item, href: null, clickable: false, kind: item.kind ?? "current" };
    const href = buildReturnHref(item.path, sourceUrl, options);
    return { ...item, href, clickable: clickable(item) };
  });
}

// 截断并保留被收起的中间层：visible 与 truncate() 同形（省略标记在中间），
// hidden 是收进“三个点”下拉的那几层，渲染下拉时每项都要再补继承参数。
export function truncateMenu(items, { max = 4 } = {}) {
  const list = items ?? [];
  if (list.length <= max) return { visible: list.slice(), ellipsis: null, hidden: [] };
  const tailCount = Math.max(1, max - 2);
  const head = list[0];
  const tail = list.slice(-tailCount);
  const hidden = list.slice(1, list.length - tailCount);
  const marker = { ellipsis: true, title: "…", items: hidden };
  return { visible: [head, marker, ...tail], ellipsis: marker, hidden };
}

function lastPathSegment(path) {
  const parts = String(path ?? "").split("/").filter(Boolean);
  return parts.length ? parts[parts.length - 1] : null;
}

function titleForSegment(titles, segment) {
  return (titles && Object.prototype.hasOwnProperty.call(titles, segment)) ? titles[segment] : segment;
}

function emptyVerification() {
  return {
    ok: true, // 没有来源就没有可继承的状态，裸层级链接即原始行为
    setEqual: true,
    countEqual: true,
    countFormula: "0 === 0",
    sourceFields: [],
    targetFields: [],
    sourceCount: 0,
    targetCount: 0,
    missing: [],
    unexpected: [],
  };
}

// 编排入口：按两条分支产出可直接渲染的完整面包屑 trail。
// 这是修复的主入口，demo 与渲染器都消费它的返回值。
export function buildTrail(input = {}) {
  const {
    path = "",
    titles = {},
    sourceUrl = null,
    history = null,
    referrer = null,
    currentUrl = null,
    entry = "auto",            // "list" | "search" | "auto"
    searchTerm = null,
    currentTitle = null,
    homeTitle = "首页",
    fields = LIST_QUERY_FIELDS,
    keyFields = DEFAULT_KEY_FIELDS,
    strategy = "full",
    max = 4,
    includeCurrent = true,
  } = input;

  const source = resolveSourceUrl({ sourceUrl, history, referrer, currentUrl });
  const mode = entry === "auto"
    ? (source.url ? detectEntry(source.url) : "list")
    : entry;

  if (mode === "search") {
    return buildSearchTrail({
      source, searchTerm, path, titles, currentTitle, includeCurrent, homeTitle, fields,
    });
  }
  return buildListTrail({
    path, titles, source, fields, keyFields, strategy, max, currentTitle, homeTitle,
  });
}

// 搜索分支：不拼目录。首页 + 搜索词层（href 直接复用历史那条搜索地址）
// + 可选的当前文件文字层。返回地址就是完整的上一条，参数一个不丢。
function buildSearchTrail({ source, searchTerm, path, titles, currentTitle, includeCurrent, homeTitle, fields }) {
  const sourceHref = source.url;
  let term = searchTerm;
  if (term == null && sourceHref) {
    const { entries } = parseUrl(sourceHref);
    term = entries.find(([k]) => SEARCH_KEYS.includes(k))?.[1] ?? "";
  }
  term = term ?? "";
  const searchPath = sourceHref ? parseUrl(sourceHref).pathname : "/search";
  const items = [{
    kind: "home",
    title: homeTitle,
    path: "/",
    href: "/",
    isLast: false,
    clickable: true,
  }, {
    kind: "search",
    title: term ? `搜索“${term}”` : "搜索",
    term: String(term),
    path: searchPath,
    // 直接取历史上一条的完整地址，不再重新拼，保证 q 与搜索自带的筛选/分页全在
    href: sourceHref ?? searchPath,
    isLast: false,
    clickable: Boolean(sourceHref),
  }];
  const segment = lastPathSegment(path);
  const currentLabel = currentTitle ?? titleForSegment(titles, segment) ?? segment;
  if (includeCurrent && currentLabel) {
    items.push({
      kind: "current",
      title: currentLabel,
      path: path || null,
      href: null,
      isLast: true,
      clickable: false,
    });
  }
  const returnItem = items.find((i) => i.kind === "search");
  const verification = sourceHref
    ? verifyReturn({ sourceUrl: sourceHref, targetHref: returnItem.href, fields })
    : { ok: false, setEqual: false, countEqual: false, sourceCount: 0, targetCount: 0, missing: [], unexpected: [], countFormula: "0 === 0" };
  return {
    mode: "search",
    sourceUrl: sourceHref,
    sourceOrigin: source.origin,
    entry: "search",
    items,
    hidden: [],
    ellipsis: null,
    returnItem,
    returnUrl: returnItem.href,
    verification,
    spellings: null,
  };
}

// 列表分支：首页 + 层级路径，全部可导航层继承来源参数，当前层纯文字；
// 省略标记的下拉项同样补参数。
function buildListTrail({ path, titles, source, fields, keyFields, strategy, max, currentTitle, homeTitle }) {
  const built = build(path, titles);
  if (currentTitle != null && built.length) built[built.length - 1].title = currentTitle;
  const home = { kind: "home", title: homeTitle, path: "/", isLast: false };
  const fullTrail = [home, ...built];

  const enrichOpts = { fields, keyFields, strategy };
  const enrichedFull = withReturnHrefs(fullTrail, source.url, enrichOpts);

  const menu = truncateMenu(enrichedFull, { max });
  // truncateMenu 收到的虽是已补链对象，这里对下拉 hidden 再统一补一次，
  // 保证挂到省略标记上的每一项都带着继承参数（题面第四处）。
  const enrichedHidden = withReturnHrefs(menu.hidden, source.url, enrichOpts);
  if (menu.ellipsis) menu.ellipsis.items = enrichedHidden;

  // 直接“上一级”= 当前层的前一层（文件在根目录时就是首页）
  const currentIdx = enrichedFull.length - 1;
  const returnItem = enrichedFull[Math.max(0, currentIdx - 1)] ?? enrichedFull[0];
  const returnUrl = returnItem?.href ?? normalizeCrumbPath(path);

  const verification = source.url
    ? verifyReturn({ sourceUrl: source.url, targetHref: returnUrl, fields })
    : emptyVerification();

  const spellings = source.url
    ? measureSpellings(returnItem?.path ?? normalizeCrumbPath(path), source.url, { fields, keyFields })
    : null;

  return {
    mode: "list",
    sourceUrl: source.url,
    sourceOrigin: source.origin,
    entry: "list",
    items: menu.visible,
    hidden: enrichedHidden,
    ellipsis: menu.ellipsis,
    returnItem,
    returnUrl,
    verification,
    spellings,
  };
}

// 两种拼法（外加 none 旧拼法对照）各算一次可用性（状态覆盖 / 集合判据）
// 与地址长度（字符数 + UTF-8 字节数）。
export function measureSpellings(targetPath, sourceUrl, options = {}) {
  const { fields = LIST_QUERY_FIELDS, keyFields = DEFAULT_KEY_FIELDS } = options;
  const report = {};
  for (const strategy of ["full", "key", "none"]) {
    const href = buildReturnHref(targetPath, sourceUrl, { fields, keyFields, strategy });
    const v = verifyReturn({ sourceUrl, targetHref: href, fields });
    report[strategy] = {
      strategy,
      href,
      length: href.length,
      bytes: utf8ByteLength(href),
      sourceFieldCount: v.sourceCount,
      carriedFieldCount: v.targetCount,
      coverage: v.sourceCount === 0 ? 1 : Number((v.targetCount / v.sourceCount).toFixed(4)),
      exact: v.ok,
      countEqual: v.countEqual,
      missing: v.missing,
    };
  }
  return report;
}

function utf8ByteLength(s) {
  if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(String(s)).length;
  return Buffer.byteLength(String(s), "utf8");
}

// 按“分享需求”挑拼法：产品内面包屑永远走 full（判据要求集合相等）；
// 对外分享时先看完整地址是否在长度预算内，超了才退 key，并明确报出丢失字段。
export function chooseSpelling(spellings, { share = false, maxLength = 2048 } = {}) {
  const full = spellings?.full;
  const key = spellings?.key;
  if (!full) return { choice: "none", reason: "没有可用的拼法度量。" };
  if (!share) {
    return {
      choice: "full",
      href: full.href,
      reason: "产品内面包屑返回必须满足筛选集合相等判据，只有 full 完整继承；地址变长是内部路由可接受的代价。",
    };
  }
  if (full.length <= maxLength) {
    return {
      choice: "full",
      href: full.href,
      reason: `分享场景：完整地址 ${full.length} 字符未超过预算 ${maxLength}，用 full，接收方打开看到的就是离开时同一套筛选与分页。`,
    };
  }
  if (key && key.length <= maxLength) {
    return {
      choice: "key",
      href: key.href,
      reason: `完整地址 ${full.length} 字符超过分享预算 ${maxLength}，改用关键项拼法（${key.length} 字符）；代价是丢失 ${key.missing.join("、") || "无"} 等状态，需产品确认。`,
    };
  }
  return {
    choice: "key",
    href: key?.href ?? full.href,
    reason: `两种拼法都超过预算 ${maxLength}，仍取较短的 key；对外分享应改用短链服务，而不是在面包屑里继续硬拼参数。`,
  };
}

// 给搜索引擎 / 客户端消费的结构化 trail：item 用补全后的 href（带状态参数）
export function structuredTrail(trail) {
  const items = trail?.items ?? [];
  return items
    .filter((i) => !i.ellipsis)
    .map((i, idx) => ({
      "@type": "ListItem",
      position: idx + 1,
      name: i.title,
      item: i.href || i.path,
    }));
}

// HTML 转义（与 seo 模块同一套口径），标题 / 地址进属性前都转义
export function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"]/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;",
  }[c]));
}

// 把 trail 渲染成面包屑 HTML，落实“当前层只留文字”和“省略下拉项也是带参链接”：
// 可导航层渲染 <a href>；当前层渲染 <span aria-current="page">；
// 省略号渲染成带下拉菜单的结构，菜单项使用继承后的 href；层间插语义分隔符。
export function renderBreadcrumbHtml(trail, { ariaLabel = "面包屑", separator = "/" } = {}) {
  const items = trail?.items ?? trail ?? [];
  const nodes = items.map((item) => {
    if (item.ellipsis) {
      const menu = (item.items ?? [])
        .map((sub) => `<li class="breadcrumb-menu-item"><a href="${escapeHtml(sub.href)}">${escapeHtml(sub.title)}</a></li>`)
        .join("");
      return `<li class="breadcrumb-item breadcrumb-ellipsis-item">`
        + `<button type="button" class="breadcrumb-ellipsis" aria-haspopup="true" aria-expanded="false" title="展开中间层级">…</button>`
        + `<ul class="breadcrumb-menu">${menu}</ul></li>`;
    }
    const label = escapeHtml(item.title);
    if (item.clickable && item.href) {
      return `<li class="breadcrumb-item"><a class="breadcrumb-link" href="${escapeHtml(item.href)}">${label}</a></li>`;
    }
    const currentAttr = item.isLast || item.kind === "current" ? ' aria-current="page"' : "";
    return `<li class="breadcrumb-item"><span class="breadcrumb-current"${currentAttr}>${label}</span></li>`;
  });
  const sep = `<li class="breadcrumb-separator" aria-hidden="true">${escapeHtml(separator)}</li>`;
  return `<nav class="breadcrumb" aria-label="${escapeHtml(ariaLabel)}"><ol class="breadcrumb-list">${nodes.join(sep)}</ol></nav>`;
}
