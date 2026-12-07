# breadcrumb

文件管理场景的面包屑纯逻辑模块。原有能力是路径拆分、层级截断、末项不可点与
结构化标记；本次针对访谈里的“点面包屑返回后筛选 / 分页 / 搜索状态全丢”事故，
补上**返回状态继承**这一层：面包屑每一层链接的地址都由“目录层级路径 + 离开
详情前那条列表 / 搜索地址的查询参数”拼成，当前层只渲染文字，省略号下拉里的
每一项同样继承参数；列表入口与搜索入口走两条分支；并给出 full / key 两种拼法
的可用性与地址长度度量及按分享需求的选择规则。

```bash
node --test breadcrumb/          # 面包屑自检 46 条（原有 11 条 + 新增 35 条）
npm test                         # 仓库全部自检 789 条
node breadcrumb/demo.mjs         # 访谈 41 秒场景回放、验收冒烟，并写
                                 # artifacts/breadcrumb-conclusions.json
```

## 事故与修复口径

访谈中用户从带筛选、停在第 4 页的文件列表进入详情，点面包屑“上一级”后页面
刷新，列表回到第一页、筛选清空、搜索框变空；重新选条件、翻四页、再进详情，
改过的三处内容也看不到了，全程 41 秒里 38 秒花在重新找文件。用户操作没有错，
错在返回地址是拼出来的：`build()` 只累计层级路径（`/a/b/c`），客户端又把拿到
的地址原样渲染成链接、不做任何补全，查询状态一个字都没带上。

修复不另外记一份状态，而是直接取浏览历史里上一条的完整地址（列表页或搜索结果
页地址），按列表查询接口的参数契约把查询串继承到每一层 crumb。题面的四条具体
问题与对应实现：

1. **返回地址丢筛选 / 分页状态**：`buildTrail()` 的 list 分支用 `build()` 产出
   层级项，再经 `withReturnHrefs()` 给每个可导航层调用 `buildReturnHref(path,
   sourceUrl)`——路径取面包屑累计层级，查询串由 `inheritedEntries()` 从来源地址
   按 `LIST_QUERY_FIELDS` 契约取出（接口收什么就带什么，`utm_*` 等契约外参数
   不带）。直接父层“周报”的返回地址因此是
   `/files/产品库/研发中心/周报?type=doc&owner=design&tag=q3-report&updated=30d&page=4&pageSize=20`，
   与离开列表时的参数集合完全一致。
2. **两种入口分开处理**：`buildTrail({ entry })` 分 `list` / `search` 两支，
   `entry:"auto"` 时由 `detectEntry()` 按搜索路由（`/search`）识别。列表入口
   拼层级并继承参数；搜索入口“压根没有层级路径”，改为渲染
   `首页 / 搜索“<词>” / <当前文件>`，搜索词层的 `href` **直接复用历史那条搜索
   结果完整地址**（不重新拼，`q`、搜索自带筛选与页码全在），标题由
   `searchTermOf` 等价的解析逻辑从 `q/keyword/kw` 取出（别名归一到 `q`）。
3. **当前层被渲染成链接**：`build()` 早已把末项标 `isLast`，`clickable()` 对
   `isLast` / `ellipsis` 返回 false；`withReturnHrefs()` 对当前层强制
   `href:null, clickable:false, kind:"current"`，`renderBreadcrumbHtml()` 把它
   渲染成 `<span aria-current="page">` 而不是 `<a>`，点一下不再等于刷新自己。
4. **省略层下拉同样丢状态**：`truncate()` 的省略标记是个裸 `{ ellipsis:true }`，
   中间层被直接丢弃。新增 `truncateMenu()` 在保持 `truncate()` 可见形状不变的
   同时返回 `hidden`（被收起的中间层）；`buildTrail()` 对这些层逐一
   `withReturnHrefs()` 并挂到省略标记的 `items` 上，渲染器输出
   `button + ul.breadcrumb-menu > li > a[href 带参]`，下拉里每一跳都过同一套
   字段核对。

参数来源是浏览历史而不是新存储：`previousFromHistory(history)` 取路由历史栈
（旧→新）栈顶前一条，兼容字符串数组与 `{entries|stack|history}`、条目为字符串
或 `{url|href|path}`；`sourceFromReferrer()` 读 `document.referrer` 形态的
来源；`resolveSourceUrl()` 按“显式传入 > 历史栈上一条 > referrer”收敛成
`{ url, origin }`。这也回应了题面最后的判断：浏览器后退好用是因为它存了完整
地址；SPA 内部路由不自带这个前提，所以路由要把自己的历史栈交进来（或用
referrer），模块只负责读取，不另建状态。

## 正确性判据与算式

题面给的判据是“返回地址带回来的筛选条件集合必须等于离开时的那一套”，算式是
“地址里带的筛选字段个数等于离开列表页时的字段个数”。实现里：

- `presentFields(url)` 按 `LIST_QUERY_FIELDS` 契约取在场字段（去重、保序、
  别名归一）；`countStateFields(url)` 数契约内全部状态字段，
  `countFilterFields(url)` 数其中 `filter` + `search` 类的筛选字段。
- `verifyReturn({ sourceUrl, targetHref })` 同时返回：
  - `countEqual` / `countFormula`：字段个数算式，如 `"6 === 6"`；
  - `setEqual`：字段名集合相等（`missing` / `unexpected` 都为空）；
  - `ok`：集合相等**且** `queryEntriesEqual()` 核对键值与顺序原样保留。

个数相等只是必要条件：测试里构造了“同为 6 个字段但把 `pageSize` 换成 `sort`”
的地址，`countEqual=true` 而 `setEqual=false`、`ok=false`；字段名相同但
`page=4` 被改成 `page=1` 时 `ok` 同样为 false。旧的裸路径地址在场景数据上是
`"0 === 6"`，被明确判为不通过。

## 两种拼法：可用性与地址长度

`measureSpellings(targetPath, sourceUrl)` 对同一父层路径各算一次 full / key
/ none 三种拼法的 `length`（字符）、`bytes`（UTF-8）、携带字段数、覆盖率
`coverage` 与集合判据 `exact`。`breadcrumb/demo.mjs` 用访谈场景数据实算的
数字（fixture：4 个筛选 `type/owner/tag/updated` + `page=4` + `pageSize=20`）：

| 拼法 | 字符长度 | UTF-8 字节 | 携带/离开字段 | 覆盖率 | 集合判据 | 丢失字段 |
| --- | ---: | ---: | ---: | ---: | --- | --- |
| full（完整继承） | 85 | 103 | 6/6 | 1.0000 | true | — |
| key（只带关键项） | 66 | 84 | 4/6 | 0.6667 | false | page、pageSize |
| none（旧的裸路径） | 18 | 36 | 0/6 | 0 | false | 全部 6 个 |

`chooseSpelling(metrics, { share, maxLength })` 按分享需求挑：产品内面包屑返回
一律 `full`——判据要求集合相等，key/none 都不合格，地址变长是内部路由可接受的
代价；对外分享时，完整地址在长度预算（默认 2048 字符，真实网关限制应按
`bytes` 与服务端上限复核）内仍选 `full`，保证接收方看到同一套筛选与页码；
`full` 超预算才退 `key`，并在理由里明确报出 `missing` 字段（本场景预算压到
70 字符时即落到 key，丢失 page/pageSize 需产品确认）；两种都超预算时建议改走
短链服务而不是继续硬拼。demo 里的 13 条验收断言与
`artifacts/breadcrumb-conclusions.json` 保存了这套实算结果。

## 其他边界

- **hash 路由**：`parseUrl()` 识别 `#/path?query` 形式的 SPA 内部地址（mode
  为 `"hash"`），`buildReturnHref()` 检测到来源是 hash 路由时产出带 `#` 前缀
  的地址，`verifyReturn()` 能直接核对 `#/...?` 目标；普通锚点 `#section` 不
  会被误判为路由。
- **编码与重复键**：查询条目按有序数组保留重复键；序列化用
  `encodeURIComponent`（中文如“预算审批”编成 `%E9%A2%84%E7%AE%97...`），
  解析兼容 `+` 与畸形百分号；`new URL` 失败的脏字符串走手工拆 query 兜底，
  不抛错。
- **HTML 安全**：`renderBreadcrumbHtml()` 对标题与 href 做 `escapeHtml()`
  （`& < > "`），测试覆盖 `<script>` 标题不产生注入。
- **无来源降级**：直接落地详情、历史栈只有一条且无 referrer 时，`sourceUrl`
  为 null，trail 退化为原始裸层级链接（不拼 `?`），保持旧行为可用。
- **跨层级沿用页码的语义**：按题面“省略层跳转也要继承参数”的统一规则，祖先
  层级链接带着同一套 `page` 等参数；目标目录数据不足时页码是否越界由服务端
  列表查询接口按目标目录裁剪（参数带不带全直接决定返回哪一页），直接父层
  （即来源列表本身）保证精确回到离开时的那一页。

## 文件

- `src/breadcrumb.mjs`：原有 `build / truncate / clickable / structured` 签名与
  行为不变；新增契约常量、URL/参数工具、来源解析、`buildReturnHref`、
  `verifyReturn`、`truncateMenu`、`buildTrail`、`measureSpellings`、
  `chooseSpelling`、`structuredTrail`、`escapeHtml`、`renderBreadcrumbHtml`。
- `test/breadcrumb.test.mjs`：原有 11 条自检，未改动。
- `test/breadcrumb-state.test.mjs`：新增 35 条，覆盖两条入口、判据正反例、
  历史来源优先级、省略层继承、HTML 结构与转义、hash 路由、度量与选择规则、
  端到端算式。
- `demo.mjs`：访谈场景回放 + 验收冒烟，退出码非 0 即有不变量被破坏。
