# 首屏 20 请求的优先级队列：自适应提权阈值、缓存策略去重窗口与队列架构选型

对应实现：`request/src/request.mjs`（确定性堆 + 生产队列客户端）、
`request/src/scenario.mjs`（20 请求固定序列 + 虚拟时钟回放 + HOL 度量），
可执行规格：`request/test/request-scenario.test.mjs`（25 个用例，`node --test` 全绿），
可复现报告：`node request/bench/queue-compare.mjs`（退出码 0，末尾断言全过）。

## 1. 问题复盘

页面一次首屏加载同时发出 20 个请求，而浏览器对同一源的 HTTP/1.1 并发连接上限是 6
（题面给定）。没有自控队列时，这些请求直接灌给浏览器，超出 6 的部分在浏览器内部
按提交顺序排队，表现为「请求逐个出现、而不是一起出现」，且首屏关键资源
（CSS/JS、首屏数据、LCP 图）可能排在埋点、头像、下单等低优先级请求后面。

要做的四件事，每件都有一个不能拍脑袋的量 / 一条不能错的边界：

1. **自己的队列控优先级**：首屏关键请求先走；同优先级内顺序必须确定。
2. **优先级会饿死低优先级**：给低优先级一个最长等待，超时提权（aging）。
   提权阈值 = **高优先级请求的平均到达间隔 × 队列深度**，由序列统计导出。
3. **相同 URL 去重**：窗口长则省请求但可能拿到过期数据，短则反之；
   窗口长度由**接口缓存策略**（`Cache-Control`）定出。
   反例：两个相同 URL 的 POST（如下单）是两个独立动作，去重会吃掉第二单，
   所以去重**只对幂等方法生效**。
4. **可复现与可选型**：同一请求序列跑两次必须得到同一执行顺序；
   单一优先级堆 vs 按域名分队列，各算一次队头阻塞时长，按时长排序选一个。

## 2. 三个交付数字

| # | 参数 | 取值 | 导出过程 | ±20% 容差带 |
|---|---|---:|---|---|
| 1 | 并发上限 `CONCURRENCY_LIMIT` | **6** | 题面原文「浏览器并发上限六」；应用队列并发对齐浏览器连接上限，避免在浏览器里再出现一层不可控排队 | [4.8, 7.2] → 整数 6 |
| 2 | 提权阈值 `PROMOTE_THRESHOLD_MS` | **100 ms** | 8 个关键请求到达时刻 `0,10,…,70` → 平均间隔 Āt = (70−0)/(8−1) = **10 ms**；不老化回放测得单队列峰值深度 Q = **10**；T = Āt·Q = **100 ms** | [80, 120] |
| 3 | 去重窗口 `DEDUP_WINDOW_MS` | **60 000 ms（60 s）** | 被重复请求的 `GET /v1/cart/summary` 声明 `Cache-Control: public, max-age=60`；窗口与服务端新鲜期对齐 = 60×1000 | [48 000, 72 000] |

三个数都不是手写常量：`scenario.mjs` 模块加载时调用 `calibratePromoteThreshold()`
跑一遍「不老化」校准回放得到 Q，再用 `promoteThresholdFromStats()` 算出
`PROMOTE_THRESHOLD_MS`；测试把导出常量与公式输出 `assert.equal` 钉死，
bench 每次运行重新打印全部中间量。任何在 ±20% 带内的不同合理取法
（例如阈值取 90/110、窗口取 50s/70s）机制结论不变，本实现按题面口径取**公式原值**。

### 2.1 阈值公式为什么是「间隔 × 深度」

高优先级流以平均 Āt 的间隔持续到达，队列里压着 Q 个请求时，高优先级积压
排空的时间尺度约为 Q·Āt。一个低优先级请求如果等待超过这个估计值，
说明「等关键流排空」的预期已经落空——继续按优先级压制它就可能饿死，
此时把它提权是有数据依据的，而不是拍一个超时秒数。

落地为两趟确定性回放（`calibratePromoteThreshold`）：

```
第一趟：single-heap、aging 关闭 → 采样每个派发边界的等待队列长度 → Q = peakWaiting = 10
统计  ：Āt = meanArrivalGap(8 个 CRITICAL.at) = 10ms
阈值  ：T = promoteThresholdFromStats({ meanHighArrivalGapMs: 10, queueDepth: 10 }) = 100ms
第二趟：以 T=100 开启 aging 的正式回放（两种架构共用同一 T，保证对照只比队列结构）
```

本序列中 7 个低优先级任务在等待 **106–118 ms** 时被同一轮老化扫描提权
（事件粒度下首个满足 `wait ≥ 100` 的时刻），与阈值设计精确吻合。

### 2.2 去重窗口为什么等于 max-age

去重有两级，语义不同：

- **in-flight 合并**：同一幂等 key 已有在途 Promise，后来者直接复用，窗口无关、
  永不产生过期问题（合并的就是同一个响应）。
- **窗口缓存**：请求已完成，在窗口内对相同 key 直接返回上次结果。窗口必须
  不超过服务端承诺的新鲜期：接口说 `max-age=60`，那么 60s 内的响应在
  HTTP 缓存语义下本来就是新鲜的，客户端去重窗口取 60s **不会拿到比浏览器
  缓存更旧的数据**；取更长才会引入过期风险，取更短则白白放弃服务端给的
  新鲜窗口、省请求效果变差。

策略映射（`dedupWindowMsFromPolicy`，均有测试）：

| 接口策略 | 去重窗口 | 理由 |
|---|---:|---|
| `max-age=60`（cart/summary） | 60 000 ms | 与新鲜期对齐 |
| `max-age=300`（reviews） | 300 000 ms | 同上 |
| `no-store`（埋点 collect） | 0 | 响应禁止存储，只保留 in-flight 合并 |
| `no-cache` | 0 | 用前必须回源校验，不做无校验窗口 |
| 无 Cache-Control | 客户端默认 60 000 ms（可配置） | 由队列默认值兜底 |

### 2.3 幂等门与下单反例

去重键是 `METHOD + 归一化 URL`（去 fragment、保留 origin/path/query）。
方法门按 RFC 9110 幂等集合 `GET/HEAD/PUT/DELETE/OPTIONS/TRACE` 放行；
`POST/PATCH/CONNECT` 一律绕过整张去重表，`stats.nonIdempotentBypassed` 计数。

场景里的反例被测试钉死：序列末尾两个
`POST https://api.shop.test/v1/orders`（URL 与 body 完全相同，代表连点/两单）
在 single-heap 回放中产生**两条 dispatch 事件、占用两次 worker、两个独立结果**；
同序列里 `d-cart2` 对 `c-cart` 的重复 GET 则在 t=200 命中 window 去重
（c-cart 已于 t=130 完成，age=70ms ≪ 60 000），不占 worker。
窗口边界另有合成用例：`max-age=1s` 时重复请求落在 age=1000ms（等号）命中、
age=1001ms 重新执行。

## 3. 调度内核与确定性

### 3.1 全序键的优先级堆

`PriorityHeap` 是手写二叉堆（无第三方依赖），比较键为三元组全序：

```
(调度秩 effRank 升序, 入队时刻 tieTime 升序, 提交序号 seq 升序)
```

- 业务优先级 `PRIORITY = { CRITICAL:0, NORMAL:1, BACKGROUND:2 }` 入堆时
  映射成带间隔的调度秩 `SCHED_RANK = { CRITICAL:0, AGED:10, NORMAL:20, BACKGROUND:30 }`，
  给老化提权留出独立的 `AGED` 带；
- 同秩内按入队时刻 FIFO，保证「等得最久的先出」；同一事件刻的平局由
  单调递增 `seq`（= 序列位置 / 客户端提交序号）裁决；
- 老化用 `reprioritize()` 原地改键并上浮恢复堆序，不需要惰性删除。

**为什么提权进独立 AGED 带而不是直接提到 CRITICAL**：若把超时后台任务
直接升到 0 并按 seq 排序，提交更早的提权任务会越过只晚到几十毫秒的原生
关键请求——在本序列里会让促销条 `c-promo`（关键）最后才派发，与
「首屏关键先走」自相矛盾。AGED 带（10）保证两条承诺同时成立：
原生关键请求（秩 0）**绝对优先**，任何提权任务都不能越过；超时低优先级
（秩 10）又稳定越过所有未提权的普通（20）/后台（30），饿死被终止。
场景回放中可验证不变量：8 个关键请求最晚派发于 t=160，7 个提权任务最早
派发于 t=168（测试 `aging：…关键请求绝对优先`）。

### 3.2 为什么两次运行顺序必然相同

1. 回放引擎是**虚拟时钟离散事件仿真**：事件只有 `arrive/complete`，
   同刻按 `(time, rank[complete 先于 arrive], seq)` 确定性排序；
   没有 `Math.random`、没有真实定时器、没有 `Date.now` 参与排序键。
2. 所有顺序裁决都是全序（秩 / 时刻 / seq），不依赖 `Object.keys` 遍历、
   Map 迭代顺序之外的任何东西（域名队列遍历显式 `sort()` 字典序）。
3. 时间全部来自序列表的 `at` 与 `serviceMs`；客户端则把时钟做成可注入
   `clock()`，测试用假时钟手动 `advance` + `tick()` 驱动老化。
4. 验证：`runsAreDeterministic()` 对两种策略各回放两次，
   `orderSignature` 与完整 `order` 数组 `deepEqual`；另有真实客户端在
   两个独立实例上跑同一脚本，派发序号均为 `[1,3,2]`。

### 3.3 生产客户端与仿真同构

`createRequestQueue(options)` 是可直接接入真实 `fetch` 的实现：
`concurrency/strategy/domainConcurrency/promoteAfterMs/dedupWindowMs/clock/onEvent`
全部可配；请求体支持 `(spec, fn, opts)` 两种传参风格；任务 Promise、
成功结果进窗口缓存、失败删条目允许重试、完成后自动 `pump()`。
仿真器与客户端共用同一个 `PriorityHeap`、同一套老化判据和同一个幂等去重门，
因此仿真里的顺序结论对真实客户端成立（客户端行为另有 8 个异步用例覆盖）。
原有 `createClient`（超时/取消/重试/FIFO/in-flight 去重）**一字未改**，
`request/test/request.test.mjs` 原 8 例全绿。

## 4. 两种队列架构的队头阻塞对照

### 4.1 度量定义

对每条队列 q（single-heap 时只有 `__global__`；per-domain 时每个域名一条）：

- 记录每个任务的等待区间 `[enqueuedAt, startAt]`，合并成队列「存在积压」
  的时间并集 `U_q`；
- 任务 h 作为队头被服务的区间是 `[startAt_h, endAt_h]`；
- **队头阻塞时长**
  `HOL(q) = Σ_h | [startAt_h, endAt_h] ∩ U_q |`，
  即「队头请求正在服务、而同队列仍有等待者」的时长累加（每个被积压暴露的
  队头服务毫秒都计入）；`HOL(arch) = Σ_q HOL(q)`。
- 同时报告两个不依赖该定义的旁证：`totalWaitMs = Σ(start−enqueue)`、
  `maxWaitMs = max(start−enqueue)`（最坏单次队头等待）。

两种架构跑**同一序列、同一阈值 T=100、同一并发口径**；区别仅在队列结构。
并发模型按浏览器真实连接语义取：single-heap 是应用层全局 6 worker 的保守模型；
per-domain 每个域名独立堆 + 独立 6 worker（对齐浏览器每源 6 连接）。

### 4.2 实测数据（`node request/bench/queue-compare.mjs`）

| 指标 | A：单一队列 + 优先级堆（全局 6） | B：按域名分队列（每域 6） |
|---|---:|---:|
| 执行 / 去重 | 19 / 20，窗口去重 1 | 19 / 20，窗口去重 1 |
| 老化提权次数 | 7 | 0（域内积压浅，阈值未触发） |
| 峰值队列深度 | 10 | 2（单域最大值） |
| **队头阻塞时长 HOL** | **1548 ms** | **420 ms** |
| 累计排队 totalWait | 1802 ms | 76 ms |
| 最大单次等待 maxWait | 246 ms | 50 ms |
| 完成时刻 makespan | 530 ms | 284 ms |

B 的分域明细：

| 域名队列 | 任务数 | HOL | totalWait | maxWait |
|---|---:|---:|---:|---:|
| `api.shop.test` | 8 | **420** | 76 | 50 |
| `cdn.shop.test` | 4 | 0 | 0 | 0 |
| `img.shop.test` | 4 | 0 | 0 | 0 |
| `analytics.shop.test` | 3 | 0 | 0 | 0 |

机理：唯一超过每域 6 连接的是 api 域（8 个任务，含两个 260ms 的下单 POST
和 200ms 推荐），域内产生 420ms HOL、最坏等 50ms；而 img 域的 220ms 主图、
cdn 域的 150/170ms 脚本再慢，也只阻塞本域，不会像全局堆那样把
analytics 埋点、其他域名的关键资源一起拖进同一条积压链。全局堆里 19 个任务
共享 6 个 worker，慢任务（两个 260ms 下单、220ms 主图、200ms 推荐）的
服务区间与全局积压并集大量重叠，HOL 累计 1548ms。

### 4.3 排序与选择

```
按 holBlockMs 升序：
  1. per-domain  holBlockMs = 420   ← 选中
  2. single-heap holBlockMs = 1548
```

三个指标（HOL / totalWait / maxWait）排序一致，结论不依赖度量口径。
**选型：按域名分多条队列（per-domain）**，并在每条域队列内仍使用
「优先级堆 + AGED 老化 + 幂等窗口去重」——域分片消除跨域名的队头阻塞，
域内优先级保证该域首屏关键请求先行。

边界说明（避免过度结论）：若强制两种架构共享同一个全局 6 worker 预算，
跨域分发器再按全局 `(秩, 时刻, seq)` 选择队头，per-domain 在调度顺序上
就退化为 single-heap，HOL 差异消失；本对照的差异来自浏览器「每源 6 连接」
这一真实并发结构，因此 per-domain 每域 6 是与运行平台对齐的公平口径，
而不是给 B 额外开容量。该前提已在代码选项（`domainConcurrency`）和本文档中显式化。

### 4.4 两种执行顺序（双跑一致的签名）

- single-heap：
  `c-css > b-pv > n-gallery2 > b-errlog > n-gallery3 > c-js > c-product > c-hero > c-cart > c-reviews > c-font > c-promo > n-rec > b-avatar > n-inventory > n-vendor > b-scroll > o-order1 > o-order2`
  （前 6 个是 t=0–10 空闲窗口内被贪心派发的早到请求；拥塞后所有原生关键
  请求先于 AGED 提权块；提权块内部按入队年龄排序。）
- per-domain：
  `c-css > b-pv > n-gallery2 > b-errlog > n-gallery3 > c-js > n-rec > b-avatar > n-inventory > n-vendor > c-product > b-scroll > o-order1 > o-order2 > c-hero > c-cart > c-font > c-reviews > c-promo`
  （各域独立贪心，顺序是域间交错的；api 域 8 任务排队使 c-reviews/c-promo
  稍后派发，但其他域不受影响。）

## 5. 需求 → 验证映射

| 题面要求 | 落地 | 测试 / 复现 |
|---|---|---|
| 20 请求、并发 6、排队逐个出现 | `SCENARIO_REQUESTS` 20 条；`CONCURRENCY_LIMIT=6`；回放校验并发峰值 = 6 | 用例 1、8、9；bench 并发峰值断言 |
| 优先级让首屏关键先走 | `PriorityHeap` 全序键 + `PRIORITY` 三级 | 用例 6、12、22；堆单测 |
| 低优先级最长等待、超时提权 | `promoteAfterMs` + `ageSweep` + `SCHED_RANK.AGED` | 用例 10、11、23 |
| 阈值 = 高优先级平均到达间隔 × 队列深度 | `meanArrivalGap` + `calibratePromoteThreshold` + `promoteThresholdFromStats` | 用例 2；bench 打印公式输入 |
| 同 URL 去重、窗口由缓存策略定 | `dedupWindowMsFromPolicy` + 两级去重 | 用例 3、4、13、14、19、20 |
| POST 不去重（下单反例） | `isIdempotentMethod` 方法门 | 用例 5、8、14、21 |
| 三个数误差 ≤20% | 常量钉死为公式原值并标注容差带 | 用例 1–3 |
| 同序列跑两次同顺序 | 纯确定性虚拟时钟 + 全序 tiebreak | 用例 13；`runsAreDeterministic`；bench |
| 两种队列各算 HOL、排序选一个 | `simulateTrace` 双策略 + `hol` 度量 + `runComparison` | 用例 16；bench 对照表 |
| 不破坏仓库既有自检 | `createClient` 原样保留 | 全仓 `npm test`：**223 通过 / 0 失败**（原 198 + 新 25） |

## 6. 落地文件与运行方式

```bash
node --test                                                # 全仓 223 用例
node --test request/test/request-scenario.test.mjs         # 本题 25 用例
node request/bench/queue-compare.mjs                       # 数字 + HOL 对照 + 断言（exit 0）
```

- `request/src/request.mjs`：原 `createClient`（不变）、`PRIORITY/SCHED_RANK`、
  `CONCURRENCY_LIMIT/DEDUP_WINDOW_MS`、`promoteThresholdFromStats/meanArrivalGap`、
  `isIdempotentMethod/dedupKeyOf/normalizeUrl/domainOf`、
  `parseCacheControl/dedupWindowMsFromPolicy`、`PriorityHeap`、
  `createRequestQueue`。
- `request/src/scenario.mjs`：`SCENARIO_REQUESTS`、`CALIBRATION/PROMOTE_THRESHOLD_MS/SCENARIO_DEDUP_WINDOW_MS`、
  `simulateTrace`、`calibratePromoteThreshold`、`runComparison`、`runsAreDeterministic`。
- `request/test/request-scenario.test.mjs`：25 例。
- `request/bench/queue-compare.mjs`：报告 + 不变量断言（含子进程自跑校验）。

无第三方依赖，Node 18 可运行。
