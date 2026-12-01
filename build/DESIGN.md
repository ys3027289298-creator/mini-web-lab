# build · 路由代码分割的粒度、公共依赖与首屏预算

题述场景：首屏主包 3.03 MB，其中塞了三个首屏用不到的图表库（合计 1.35 MB）；按路由分割后
请求数从 1 涨到 16（“十几”），每个请求都有握手/流建立开销。本文给出可执行的模型、策略与
三个结论数，实现见 `src/build.mjs`，自检见 `test/build-scenario.test.mjs`，复算脚本见
`bench/plan-report.mjs`。

```bash
node --test build/                 # build 模块 22 项自检
node build/bench/plan-report.mjs   # 打印参考计划与全部数字
```

## 结论：三个数

| 交付项 | 取值 | 来源 |
|---|---|---|
| **分割粒度（单块目标体积）** | **125 KB**（125,000 B）；工程目标带 100–150 KB，硬上限 **250 KB** | `g* = B·t`，默认剖面 10 Mbps × 100 ms |
| **公共依赖策略门限** | **被 ≥ 2 条路由闭包引用 且 体积 ≥ 20 KB** 的模块抽 `shared` 块；策略 `runtime-shared-on-demand`（运行时单例、按需加载、不进首屏 vendor；共享块按路由亲和簇分组、受 250 KB 上限约束） | `SHARED_POLICY`，门限对齐 webpack `splitChunks.minSize=20KB / minChunks=2` 口径 |
| **首屏体积上界** | **700 KB 原始**（gzip ≈ 209 KB）；参考图规划实测 **654 KB / 4 个请求**，判定 `ok=true` | `FIRST_SCREEN_BUDGET_BYTES`，`plan.firstScreen` |

三个数都由同一份参考依赖图（`REFERENCE_MODULES`，32 个模块 / 8 条路由 / 唯一代码 3.04 MB）
经 `planChunks` 算出并被测试钉死；换网络剖面或换图时用同一公式重算，不是拍脑袋常量。

## 1. 分割粒度：令请求开销与传输开销相等

设全量代码 `M` 字节，单块粒度 `g` 字节，则请求数 `N = ⌈M/g⌉`。记：

- 单次请求固定开销（握手 + HTTP/2 流建立/调度 + 不随字节变化的往返）为 `t`（秒）；
- 带宽为 `B`（字节/秒，注意 bps 要除以 8）。

题目给的对比式：

```
请求总开销   T_req  = N · t
传输总耗时   T_xfer = M / B
```

两者相等处即最优粒度。把 `N = M/g` 代入 `N·t = M/B`，`M` 消去：

```
(M/g) · t = M / B   ⇒   g* = B · t
```

即 **最优单块体积 = 带宽 × 单次固定开销**（带宽-延迟积）。`g < g*` 时每块的握手开销
超过其传输时间，请求数爆炸；`g > g*` 时块过粗，会把当前路由用不到的代码捆进来（正是
3 MB 主包的病），并降低缓存失效粒度。

默认参考网络（典型宽带/4G + HTTP/2：10 Mbps，单请求固定开销 100 ms）：

```
B = 10_000_000 / 8 = 1_250_000 B/s
g* = 1_250_000 × 0.10 = 125_000 B = 125 KB
```

`granularityCost` 在该点的核对（全图 3.04 MB 按 125 KB 均匀切 25 块）：

```json
{ "requests": 25, "handshakeTotalMs": 2500, "transferTotalMs": 2432.8,
  "chunkTransferMs": 100, "balanceRatio": 1 }
```

`balanceRatio = 单块传输时间 / 握手耗时 = 1`，等式成立；2500 vs 2432.8 的微小差来自
`⌈M/g⌉` 取整。切到 10 KB/块时 125 个请求、握手总开销 12.5 s，是传输时间的 12 倍以上。

粒度由网络条件定出，代码内置四档剖面（`NETWORK_PROFILES`）：

| 剖面 | 带宽 | 单次开销 | `g*` |
|---|---|---|---|
| Slow 4G（Lighthouse） | 1.6 Mbps | 150 ms | **30 KB** |
| 典型宽带/4G + H2（默认） | 10 Mbps | 100 ms | **125 KB** |
| 5G/千兆 + H2 | 50 Mbps | 20 ms | **125 KB** |
| HTTP/1.1 冷连接（TCP+TLS） | 10 Mbps | 300 ms | **375 KB** |

工程落地取 `targetBytes = g*`、`maxBytes = 2·g* = 250 KB`（硬上限，防退化大 chunk）、
`minBytes = g*/4 ≈ 31 KB`（过小的块合并）。弱网下目标降到 30 KB、强网/HTTP1 下放宽到
375 KB——同一套代码按部署网络传参即可。

> 修正项：HTTP/2 多路复用让同连接上的请求并行，加性的 `N·t` 是保守上界；真实调度下
> 握手只在连接建立时付一次，流级开销更小。但“每请求有不随体积消失的固定成本”这一
> 结构不变，`g* = B·t_eff` 的形式仍然成立，`t_eff` 取实测的单请求开销即可。

## 2. 公共依赖策略：runtime-shared-on-demand

两个路由引同一个库时，朴素路由分割会复制两份；提到 vendor 又会让首屏被迫加载当前路由
用不到的库。三种做法的取舍：

| 做法 | 重复下载 | 首屏重量 | 问题 |
|---|---|---|---|
| 全部提 vendor/首屏静态包 | 无重复 | **重**：哪怕 home 不用图表库也全载 | 回到 3 MB 主包 |
| 纯按需、各路由内联 | 可能多份 | 轻 | 公共库复制（题述“复制两份”） |
| **共享块 + 运行时单例 + 按需（采用）** | **无重复** | **轻**：首屏只载首屏闭包 | 需要正确的归属与切块规则 |

采用的规则（`planChunks` + `SHARED_POLICY`）：

1. **算路由闭包**：从每条路由的入口页面模块出发，沿 `deps` 与 `dynamicDeps` 求传递闭包，
   得到每个模块被哪些路由引用（`owners`，排序去重）。
2. **三类归属**：
   - 在 `entry`（应用引导/壳）闭包内 → `main` 初始块。基础运行时与 UI 库（runtime、
     router、store、request、ui-kit、utils、i18n、theme，共 522 KB）首屏本来就要用，
     vendor 化不浪费；
   - 被 `≥ minRoutes(2)` 条路由引用 **且** `size ≥ minBytes(20 KB)` → `shared` 块；
     其中落在首屏闭包的标 `phase:'initial'`，其余标 `phase:'lazy'`（路由域公共库，
     如 chart-core、form-kit、realtime）；
   - 其余 → 路由块；低于 20 KB 的多路由小模块（如 `date-fmt` 12 KB）**按路由复制**，
     复制代价（12 KB/B ≈ 10 ms/份）远低于为它单开请求的固定开销（100 ms），复制量在
     `totals.duplicationExtraBytes` 中显式统计。
3. **运行时共享语义**：`shared` 块是普通 ES 模块 chunk，路由用 `import()` 加载；模块注册表
   保证同一 chunk URL 只求值一次、浏览器缓存跨路由复用——多处引用只下载一份。
4. **反例防护（针对“动态模块被多处引用 → 打包器归并成一个大公共块”）**：
   - 共享模块先按**亲和连通簇**分组：两个共享模块若路由引用集合相交、或存在依赖边，
     才进同一簇（并查/连通分量，按名确定性遍历）；图表域的 `chart-core` 与 `realtime`
     聚为 `shared-lazy-1`（188 KB），表单域的 `form-kit` 单独成 `shared-lazy-2`（80 KB），
     不相干域不混块；
   - 簇内再做 FFD 装箱，**任何块不得超过 `maxBytes = 250 KB`**；单模块本身超限
     （如 echarts 900 KB、d3 260 KB）无法在模块级再切，标 `oversized` 并给出
     “改子路径导入/树摇”的告警，而不是把它和别的模块捆成更大的 chunk。

参考图里的反例 `realtime`（48 KB，被 dashboard/analytics 两处 `dynamicDeps` 引用）最终
只出现在 `shared-lazy-1` 一个块中，首屏不加载，块大小 188 KB ≤ 上限——既没有复制，
也没有退化成大 chunk。

## 3. 参考依赖图与分块结果

图按题述叙事构造：旧单包口径全部模块可达 = **3,041 KB（3.03 MB）**，其中
`chart-echarts 900 + chart-d3 260 + chart-chartjs 190 = 1,350 KB` 是 home 完全不引用的
三个图表库（占旧主包 44%）。8 条路由：home / dashboard / analytics / reports / settings /
profile / login / search。

`node build/bench/plan-report.mjs` 的实际输出（16 块 = 题述“十几”）：

| chunk | 类/阶段 | 体积 | gzip | 模块 |
|---|---|---:|---:|---|
| main-1 | main 初始 | 244 KB | 78 KB | ui-kit, utils |
| main-2 | main 初始 | 244 KB | 78 KB | app-shell, i18n, runtime, store, theme |
| main-3 | main 初始 | 34 KB | 11 KB | request, router |
| route-home-1 | route 首屏 | 132 KB | 42 KB | home-page, home-banner, feed-list, date-fmt |
| shared-lazy-1 | shared 懒加载 | 188 KB | 60 KB | chart-core, realtime（图表域亲和簇） |
| shared-lazy-2 | shared 懒加载 | 80 KB | 26 KB | form-kit（表单域） |
| route-dashboard-1 | route 懒加载 | 900 KB | 288 KB | **chart-echarts（oversized，需子路径拆分）** |
| route-dashboard-2 | route 懒加载 | 102 KB | 33 KB | dashboard-page, chart-wrap, date-fmt |
| route-analytics-1 | route 懒加载 | 260 KB | 83 KB | **chart-d3（oversized）** |
| route-analytics-2 | route 懒加载 | 55 KB | 18 KB | analytics-page |
| route-reports-1 | route 懒加载 | 190 KB | 61 KB | chart-chartjs |
| route-reports-2 | route 懒加载 | 150 KB | 48 KB | reports-page, report-table |
| route-settings-1 | route 懒加载 | 62 KB | 20 KB | settings-page, date-fmt |
| route-profile-1 | route 懒加载 | 195 KB | 62 KB | profile-page, avatar-upload, image-crop |
| route-login-1 | route 懒加载 | 54 KB | 17 KB | login-page, auth |
| route-search-1 | route 懒加载 | 175 KB | 56 KB | search-page, search-index |

- **首屏（home）关键路径**：`main-1 + main-2 + main-3 + route-home-1` =
  **654 KB 原始 / gzip ≈ 209 KB / 4 个请求**，相比旧主包 3,041 KB 下降 **78%**，
  且三个图表库一个字节都不在首屏。
- 全量产物 16 块、产物合计 3,065 KB；唯一代码 3,041 KB；复制冗余仅 24 KB
  （`date-fmt` 三份，正是 <20 KB 门限策略的预期代价）。
- 两个 oversized 块是真实库体积问题：echarts 应改 `echarts/core` + 按需注册图表，
  d3 应按子模块导入；规划器负责把它们隔离在路由块并告警，不污染首屏、不撑大公共块。

### 首屏体积上界

预算常量 `FIRST_SCREEN_BUDGET_BYTES = 700_000`（700 KB 原始；按 0.32 压缩率对应
gzip ≈ 224 KB，与常见首屏 JS gzip ≤ 250 KB 的预算口径同量级）。参考计划首屏实测
654 KB，`firstScreen.ok === true`，余量约 7%；预算过紧（如 100 KB）时计划返回
`ok:false` 并由测试覆盖。该上界是策略参数：换业务线可按自己的网络剖面与指标目标调整，
规划器逐图给出实测值与判定。

## 4. 确定性：同图两次构建，分块结果完全一致

`planChunks` 不使用随机数、时钟或环境相关排序，并做了三层确定性保证：

1. 入口模块先按名字排序，输出与调用方传入顺序无关（测试把模块数组 `reverse()` 后
   结果仍 `deepEqual`）；
2. 所有集合（路由名、owner 列表、chunk 内 names、首屏 chunkIds）均排序后输出；
3. 装箱用确定性 FFD（`(-size, name)` 全序），亲和簇从按名排序的种子做 DFS，
   chunk id 按固定分组顺序（main → shared-initial → shared-lazy → 排序后的路由）计数。

自检 `同样的依赖图构建两次，分块结果 deepEqual` 连续调用 `buildReferencePlan()` 两次并
`assert.deepEqual`，且覆盖 JSON 可序列化。

## 5. API 速查

```js
import {
  optimalChunkBytes,        // g* = B·t，接受剖面名或 { bandwidthBps, handshakeMs }
  deriveGranularity,        // { targetBytes, maxBytes, minBytes }
  granularityCost,          // 给定 M/g 核算 N·t vs M/B 与 balanceRatio
  planChunks,               // 路由感知规划：{ chunks, routes, firstScreen, totals, duplicated, oversized, warnings }
  buildReferencePlan,       // 题述参考场景的现成计划
  splitChunks,              // 旧原语（已修复 maxChunk 字节上限），返回 [{ names, size }]
  NETWORK_PROFILES, SHARED_POLICY, FIRST_SCREEN_BUDGET_BYTES,
} from '../src/build.mjs';

const plan = planChunks(myModules, {
  network: 'typical-h2',                 // 或自定义网络
  entry: ['app-shell'],
  routes: { home: ['home-page'], dashboard: ['dash-page'] },
  firstScreenRoutes: ['home'],
  // maxBytes / shared:{ minRoutes, minBytes, capFactor } / firstScreenBudgetBytes 均可覆盖
});
```

模块节点字段：`{ name, deps: [直接依赖], dynamicDeps: [动态导入依赖], size: 原始字节,
gzip?: 已压缩字节, routes?: [直接归属路由], dynamic?: bool }`。

测试：`build/test/build.test.mjs`（原有 9 项）+ `build/test/build-scenario.test.mjs`
（新增 13 项，覆盖公式相等点、四档网络、双跑确定性、三个数钉值、首屏排除图表库、
亲和共享簇、反例大图、复制统计、预算判定、splitChunks 上限修复）。全仓 `node --test`
共 211 项全部通过。
