# PWA 离线验收修复：核心路径缓存范围、版本切换时机与配额 LRU

对应实现：

- `pwa/src/pwa.mjs`：策略分类与隐私门、覆盖率、版本缓存计划、最后活跃截止线、
  容量上限与 LRU、登出清理、更新方式排序，以及可注入 Cache/fetch 的策略路由器
  `routeRequest`（原 5 个函数 `pickStrategy/cacheName/staleCaches/shouldPrompt/fallback`
  行为与原测试一字未改）。
- `pwa/src/scenario.mjs`：固定资源清单（34 资源 / 10 页面 / 20 老客户端 / 5 标签页）
  + 确定性回放 + 三个数字的公式校准 + 两种更新方式对照 + 事故复现。
- 可执行规格：`pwa/test/pwa-scenario.test.mjs`（31 用例），连同原 `pwa.test.mjs`
  （16 用例）共 47 例；全仓 `node --test` **303 通过 / 0 失败**（基线 272 + 新增 31）。
- 可复现报告：`node pwa/bench/cache-decision.mjs`（退出码 0，末尾断言全过；
  测试里以子进程方式再跑一次并校验关键输出）。

## 1. 事故复盘：三件事为什么同时坏

离线验收的现象是「断网后首页能打开，点商品详情白屏」。逐一对账题面三个根因：

1. **有壳没内容**：旧策略只缓存页面外壳（`index.html`）与 `/assets/` 静态资源，
   所有 `/api/` 接口数据一条没进缓存。SPA 详情路由的渲染约定是「拿到详情数据才渲染
   内容」，外壳挂载后数据请求在断网下失败且无回退 → 路由组件挂起/白屏。
   复现回放（`offlineRenderReplay('product-detail', LEGACY_SHELL_CACHED_IDS)`）：
   `shellAvailable=true` 但 `renderable=false`，缺数据恰好是
   `['api-product','api-reviews']`。
2. **旧版本缓存永驻**：缓存名不带版本时，新版本上线后 `caches` 里的旧资源仍被
   命中，用户看到旧页面；而更新提示只在用户主动刷新后才弹，新版本没有激活时机。
3. **缓存无界**：预取/访问只增不删，最终占满站点配额；浏览器在存储压力下会
   **整体清除**该源缓存（不分新旧），离线能力一夜归零。

修复把三件事都变成「由清单/统计导出的确定性决策」，而不是拍常量。

## 2. 三个交付数字

| # | 参数 | 取值 | 导出过程 | ±20% 容差带 |
|---|---|---:|---|---|
| 1 | 缓存范围 `coverageRatio` | **0.80（8/10 页面）**；核心路径 **8/8 = 1.00** | 清单 10 个路由中 8 个核心路径（首页/分类/搜索/商品详情/购物车/结算/订单列表/我的）的全部依赖（外壳+静态+该页接口）纳入保证缓存；`evaluateCoverage = 离线可用页面数 ÷ 总页面数 = 8/10` | [0.64, 0.96] |
| 2 | 版本切换时机 `RETENTION_CUTOFF_MS` | **604 800 000 ms = 7 天** | 20 个 v4 老客户端在 v5 部署时刻的「距上次活跃时长」样本（小时）`[1,2,3,4,5,6,8,10,12,18,24,30,36,48,60,72,96,168,336,720]`；最近秩 p90 = 第 `ceil(0.9×20)=18` 个 = **168h = 7d**。超过该线仍未活跃的 `old-client-19/20`（14d、30d）判为长期不打开，旧缓存不必保留 | [5.6d, 8.4d] |
| 3 | 容量上限 `CAPACITY_CAP_BYTES` | **134 217 728 B = 128 MiB** | 验收设备 `navigator.storage.estimate().quota` 固定夹具 `ORIGIN_QUOTA_BYTES = 256 MiB`；上限 = 配额 × `CAPACITY_RATIO=0.5`（留一半给 IndexedDB/localStorage 与浏览器压力回收） | [102.4 MiB, 153.6 MiB] |

三个数都不是手写常量：`scenario.mjs` 模块加载时用 `planCacheScope` /
`retentionCutoffFromLastActive` / `capacityCapBytes` 当场算出导出常量，测试把常量与
公式输出 `assert.equal` 钉死，bench 每次运行重打全部中间量。任何在容差带内的合理
取法（范围 7–9 页、截止 6–8 天、比例 0.4–0.6）机制结论不变：**核心路径全覆盖、
旧缓存按版本+活跃线清理、缓存总量被 LRU 压在配额一半以内**。

### 2.1 缓存范围为什么按「页面依赖闭环」计，而不是按资源条数

「离线可用」的最小单位是页面：一个页面只有在**外壳可导航 + 它依赖的静态资源与
接口数据全部有缓存**时才算可用。因此 `pageOfflineReady(page, cachedIds)` 检查
`page.deps` 全集合；覆盖率严格写成题面的式子：

```
coverageRatio = #{ p : ∀ dep ∈ deps(p), dep ∈ cache } / #{ all pages }
```

清单刻意安排了两个非核心页（`help`/`about`），它们各自的文档
（`help-doc`/`about-doc`）不在核心走查的缓存范围内，所以新范围下覆盖率恰为 8/10
而不是虚高的 10/10——比值反映的是「保证覆盖核心路径」的真实取舍：多缓存非核心
内容会同时推高容量与更新面。核心 8 页的依赖闭环在回放中全部 ready（测试逐页钉死）。

事故页 `product-detail` 的闭环 = 外壳与 7 个全局包体 + 4 张详情图 +
`api-product`/`api-reviews`。修复后断网回放 `renderable=true`，白屏消除。

### 2.2 缓存策略按资源类型分流（与题面一致，且可执行）

`classifyResource` 的策略字符串直接复用未改动的 `pickStrategy`，保证与既有五条
规则同口径，再补 `kind / userScoped / store`：

| 资源类型 | 判定 | 策略 | 离线回退 | 落库位置 |
|---|---|---|---|---|
| 页面导航 `type:'navigate'` | `/`、`/products/...` | **network-first** | 网络失败 → 缓存外壳；再无 → 内置 offline 兜底页 | 公共版本缓存 `shop-cache-v5` |
| 静态资源 | URL 含 `/assets/`（hash 命名、immutable） | **cache-first** | 命中即用，不发网络 | 公共版本缓存 |
| 接口数据 | URL 含 `/api/` | **network-first + 缓存回退** | 断网/5xx → 上次成功响应 | 公共版本缓存；带 `ownerId` 的用户接口进 `shop-cache-v5-user-<uid>` |
| 其他 GET | 其余 | stale-while-revalidate | 有缓存先给 | 按隐私标记分流 |
| 写请求 `POST/PATCH/...` | method ≠ GET/HEAD | network-only | 不缓存（两个相同 POST 是两个独立动作） | 不入库 |
| `Cache-Control: no-store` | 如风控挑战 `/api/v1/risk/challenge` | 按分类策略但**存储门关闭** | 不入库 | 不入库 |

`routeRequest(req, { cache, fetch, offlinePage })` 是上述策略的可执行实现，配
`createCacheStore()`（Map 型 Cache Storage 替身，`match` 即触达 LRU 时间戳）。
5 个路由器用例用 mock fetch 证明：静态第二次命中不发网络；接口在线入库、断网回退
缓存并标 `offline:true`；导航三级回退（缓存外壳 → offlinePage → none）；POST 后
缓存为空；用户接口条目带 `store:'user'` 与 `ownerId`。

## 3. 版本切换时机：版本命名、激活删旧、最后活跃截止线

### 3.1 版本化缓存名与激活清理

缓存族按 `<prefix>-v<N>` 命名（`cacheName('shop-cache', 5) = 'shop-cache-v5'`）。
`staleVersionCaches` 比原 `staleCaches` 多认版本号后的后缀，因此
`shop-cache-v4-user-u-88` 这类**旧版本用户隔离缓存**也会被列入删除，而：

- 当前主缓存 `shop-cache-v5` 与当前用户池 `shop-cache-v5-user-u-88` 保留；
- 无关前缀 `other-app-v1`（别的应用）不误删。

一次 v5 激活的 `caches.keys()` 快照回放给出删除清单（测试钉死）：

```
DELETE shop-cache-v1
DELETE shop-cache-v2
DELETE shop-cache-v4
DELETE shop-cache-v4-user-u-88
（保留 shop-cache-v5、shop-cache-v5-user-u-88；other-app-v1 不动）
```

### 3.2 删的时机由老客户端最后活跃定出

「新版本激活时删掉旧版本全部缓存」是硬规则；而**保留/回收的时间尺度**由老版本
客户端的最后活跃分布定出（数字 2，见 §2）：p90 = 7 天。落地两条时序：

- **激活即删**：新 SW 激活（无论哪种激活方式）时执行 §3.1 的全量旧缓存删除，
  旧版本不可能再被命中——直接消灭「用户永远看旧页面」。
- **休眠客户端不保留**：`planVersionSwitch` 把 `lastActiveAgoMs > 7d` 的老客户端
  标为 `dormant`（本队列 2 个：14d/30d）。这些客户端即使其旧缓存因 SW 未激活而
  残留，也会在容量 LRU / 定期清扫中优先回收；恰好在 7 天线上的 `old-client-18`
  （168h）按「超过」严格语义不算休眠。

更新提示沿用并复用原 `shouldPrompt`（有更新 + 用户活跃 + 距上次提示 ≥1h），
修复题面「只在主动刷新时才弹」：SW 检测到 `waiting` 新版本且用户活跃时即弹提示，
提供「立即刷新」——把 immediate 激活变成**用户显式触发**，而不是后台强制 reload。

## 4. 两种更新方式对照：延迟与打断各算一次

固定 5 个标签页会话轨迹（`TAB_SESSIONS`，时间相对部署 t=0；含两个部署瞬间正在
填写的关键任务、一个 4 天不关的后台仪表盘），两种方式各回放一次
（`simulateUpdateMode`），度量定义无随机量：

| 指标 | A：立即激活 `immediate`（skipWaiting+claim，2s 激活） | B：等所有标签关闭 `wait-tabs`（新 SW waiting） |
|---|---:|---:|
| 更新延迟 `activationDelayMs` | **2 000 ms（≈0）** | **345 600 000 ms = 96 h = 4 天**（最后关闭的仪表盘标签） |
| 打断次数 `interruptions` | **2**：`tab-checkout`（结算表单，任务窗 [-120s,+600s] 覆盖 t=2s）、`tab-draft`（评价草稿 [-300s,+1200s]） | **0**（激活发生在最后一个标签关闭点，无存活任务） |
| 被打断的损失 | 地址/卡号草稿、长文草稿（内存态丢失） | 无 |
| 加权代价（24h/次） | 172 802 000 ms（≈48.0h） | 345 600 000 ms（96h） |

排序规则 `rankUpdateStrategies`：主序按题面两项的安全优先级
`(打断次数 asc, 更新延迟 asc, mode 字典序)` →
**`wait-tabs`（0 打断）排在 `immediate`（2 打断）之前，选为 SW 默认激活策略**。
理由：强制刷新打断进行中的表单/草稿是不可逆损失，而延迟有界——轨迹中最坏标签
驻留 96h **小于** §2 的 7 天保留截止线，旧缓存窗口足以覆盖温和激活的等待期；
且 `wait-tabs` 的陈旧风险由「主动更新提示 + 一键立即刷新」兜底：想立刻更新的
用户点按钮即走 immediate 路径，打断边界由用户自己划定。

报告同时给出加权代价敏感性排序（新鲜度优先口径下 immediate 更省），并在
DESIGN/bench 中如实呈现，避免把单一权重伪装成唯一答案；选择由声明的安全序决定，
对同一轨迹重放不变。

## 5. 容量上限与 LRU 淘汰

上限不是「存到满为止」，而是 `cap = quota × 0.5`（数字 3）。回放构造了旧策略
无界增长的典型缓存态：30 个核心范围条目（合计 5,927,504 B，约 5.65 MiB）+
**80 张投机预取商品图，每张 2 MiB**（`pf-img-001..080`，预取突发时间网格
0–59.25s、间隔 750ms，全部早于核心走查最晚触达时刻）。

`lruEvictionPlan(entries, cap)` 是纯函数，全序排序键
`(lastUsedAt asc, key asc)`，从最久未用开始淘汰直到 `total ≤ cap`：

```
淘汰前 173,699,664 B（≈165.7 MiB）> 上限 134,217,728 B（128 MiB）
淘汰 19 条 pf-img-001 … pf-img-019（19 × 2 MiB = 39,845,888 B）
淘汰后 133,853,776 B（≈127.7 MiB）≤ 128 MiB ✔
```

- 被淘汰的恰好是最旧的 19 张预取图；**30 个核心条目全部保留**（它们的
  `lastUsedAt` 由页面走查时刻表 `visitEndAtMs` 经「依赖页面最晚访问」确定性导出，
  都晚于预取突发）。
- 同刻访问用资源 key 字典序裁决；合成用例覆盖同时间 tiebreak、单条目超大、
  cap=0/负数校验、不超限不淘汰。
- 应用自管上限只用到配额一半，给浏览器自身的配额压力回收留余量，从机制上避免
  题面说的「空间不足时浏览器清掉整个缓存」。

## 6. 隐私反例：用户数据带标识，登出主动清

题面反例：把用户隐私数据缓存到磁盘后，用户退出登录，数据仍留在缓存里 = 泄漏。
落地边界：

1. 用户域接口（`/api/v1/account/me`、`/orders*`、`/cart`、`/checkout`、
   `/addresses` 等，路径正则 + 显式 `userScoped`/`ownerId` 三重识别）不进公共
   版本缓存，而是进**按用户隔离的缓存** `shop-cache-v5-user-u-88`，条目带
   `ownerId`。
2. 登出调用 `planLogoutCleanup(caches.keys(), { ownerId })`：删除该用户**跨所有
   版本**的隔离缓存（回放中为 `shop-cache-v4-user-u-88` 与
   `shop-cache-v5-user-u-88` 两个），公共 `shop-cache-v5` 不动。
3. 登出后的覆盖率变化被量化并钉死：用户核心页（购物车/结算/订单/我的）失去
   数据闭环，整体覆盖率 0.8 → **0.4**，核心覆盖率 1.0 → **0.5**（只剩
   首页/分类/搜索/商品详情四条公共核心路径仍离线）；事故页商品详情是公共数据，
   登出后 `renderable=true`，隐私清理不伤公共离线能力。

这是刻意的取舍：离线好用（登录态下用户核心路径可离线）与隐私安全（登出即净）
通过「用户隔离池 + 登出整池删除」同时满足，而不是把隐私数据混进公共缓存。

## 7. 确定性：同一份清单重放两次，决策逐键一致

`buildDecisionReport(manifest)` 是纯数据报告：没有 `Math.random`、没有
`Date.now`、没有真实定时器；所有时间来自清单字段与固定轨迹；所有排序都是全序
（数值时刻 / key 字典序 / mode 字典序），Map/Set 仅作中间结构且输出前转排序数组。

- `runsAreDeterministic()`：同一清单两次报告 `JSON.stringify` 深相等，
  `decisionSignature`（三个数字 + 缓存 id 集合 + 覆盖行 + 删除清单 + LRU 序列 +
  更新排序 + 事故判定）一致；
- 测试另用 `JSON.parse(JSON.stringify(SCENARIO_MANIFEST))` 深拷贝副本重放，
  `numbers / evictKeys / deleteCaches / signature` 全部相同——不依赖对象身份；
- bench 末尾再独立调一次 `lruEvictionPlan(buildLruEntries(scope), cap)` 重算，
  与报告里的淘汰序列 `deepEqual`。

## 8. 需求 → 验证映射

| 题面要求 | 落地 | 测试 / 复现 |
|---|---|---|
| 离线可用页面数 / 总页面数，覆盖核心路径 | `evaluateCoverage` + `planCacheScope`；0.8 / 核心 1.0 | 用例 1、2、3；bench |
| 详情白屏（接口数据没缓存） | 清单含 `api-product/api-reviews` 依赖闭环；`offlineRenderReplay` 前后对照 | 用例 20、21、26 |
| 静态缓存优先 / 接口网络优先回退 / 导航网络优先 | `pickStrategy`（未改）+ `classifyResource` + `routeRequest` | 原 5 策略用例 + 新用例 4、25–29 |
| 缓存名带版本，激活删旧版本全部缓存 | `cacheName/staleCaches`（原）+ `staleVersionCaches/planVersionSwitch` | 原版本用例 + 新用例 8、9 |
| 删除时机由老客户端最后活跃定出 | `retentionCutoffFromLastActive` p90 = 7d + dormant 标记 | 用例 6、7、9 |
| 更新提示不只在主动刷新时弹 | 原 `shouldPrompt`（有更新+活跃+间隔）保留，DESIGN 规定 SW waiting 即触发 | 原 5 提示用例 |
| 容量 = 站点配额 × 比例，超限 LRU | `capacityCapBytes` + `lruEvictionPlan`；128MiB，淘汰 pf-001..019 | 用例 11–14 |
| 隐私数据登出主动清带用户标识缓存 | 用户隔离命名 + `planLogoutCleanup` + 登出覆盖率对照 | 用例 5、10、21、28 |
| 两种更新各算延迟与打断，按两项排序选一个 | `simulateUpdateMode/runUpdateComparison/rankUpdateStrategies`；选 wait-tabs | 用例 15–19 |
| 三个结论误差 ≤20% | 常量钉为公式原值并标注容差带 | 用例 1、6、11 |
| 同一清单重放两次同样决策 | 纯函数报告 + 签名 + 深拷贝副本 | 用例 22、23、30（bench 子进程） |
| 不破坏仓库既有自检 | 原 pwa 16 例与全仓 272 例原样通过 | 全仓 `node --test`：303 通过 |

## 9. 运行方式

```bash
node --test                                                # 全仓 303 用例
node --test pwa/test/pwa.test.mjs pwa/test/pwa-scenario.test.mjs  # 本题 47 例
node pwa/bench/cache-decision.mjs                          # 数字 + 对照表 + 断言（exit 0）
```

无第三方依赖，Node 18 可运行。接入真实 Service Worker 时，把
`routeRequest` 的 `cache` 换成 `caches.open(...)` 适配、`fetch` 换成全局
`fetch`，在 `activate` 事件里调用 `staleVersionCaches` + `caches.delete` 完成
§3.1 的删除，在登出动作里调用 `planLogoutCleanup` 的删除清单即可——决策口径与
本回放完全一致。
