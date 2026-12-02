# 搜索框卡顿修复：五万候选模糊匹配的 Worker 转移、自适应防抖、序号取消与线程模型选型

对应实现：

- `worker/src/fuzzy.mjs` —— 确定性模糊匹配内核（O(q·t) DP 子序列对齐 + 词首/连续奖励、
  全序排序、分片合并、结果签名），主线程与 Worker 同一份代码。
- `worker/src/catalog.mjs` —— 固定种子生成 50 000 条候选；128B 定长跨步二进制打包/解包；
  `transferPlan` 传输决策（`单条字节数 × 记录数` 对阈值）；分片编码。
- `worker/src/search-worker-core.mjs` + `search.worker.mjs` —— Worker 消息内核与环境适配
  （Node `worker_threads` / 浏览器 `Worker`），持有目录、分块扫描、块边界协作取消，零 DOM 引用。
- `worker/src/worker-client.mjs` —— 主线程协议客户端（init 转移、按 seq 查询/取消、回包路由）。
- `worker/src/search-session.mjs` —— 防抖窗口标定（平均击键间隔 × 1.5，夹 [120,300]ms）、
  可注入虚拟时钟、序号权威状态机。
- `worker/src/search-controller.mjs` + `dom-render.mjs` —— 串行/分片两种模型的控制器接线，
  以及只在主线程执行的 DOM 渲染 sink。
- `worker/src/scenario.mjs` —— 固定按键轨迹、三个结论的公式导出、真实双模型对照、选型规则、双跑回放。
- 可执行规格：`worker/test/search-scenario.test.mjs`（35 用例，`node --test` 全绿）。
- 可复现报告：`node worker/bench/search-report.mjs`（退出码 0，末尾硬断言全过）。

全量自检：`node --test` → **307 通过 / 0 失败**（仓库原 272 + 本题新 35）。

## 1. 问题复盘

搜索框输入一个字，用户感知卡半秒；性能面板里有一段约 **300ms** 的同步计算，
每敲一个键跑一次——把 **50 000 条**候选做模糊匹配，直接跑在主线程上，
计算期间输入事件和渲染帧全部被阻塞。

把计算挪进 Worker 不是「`new Worker` 一下」就结束，题面点了三件必须各自有边界的事：

1. **传输**：五万条不能每次查询都复制。目录要一次性传过去、由 Worker 持有；
   传什么形式、什么时候用转移所有权，要用 `单条字节数 × 记录数` 算清楚，
   超过阈值就 Transferable，而不是结构化克隆（克隆要序列化再反序列化，耗时随数据量走）。
2. **顺序**：Worker 回包可能乱序（尤其多个查询/分片并存时）。必须带请求序号，
   主线程只认最新序号，过期结果丢弃。
3. **取消**：用户连续敲键时，上一代计算要能中止；只丢结果不中止计算，旧扫描仍在
   Worker 里抢 CPU，新一代反而更慢。

另外两件题面明确的约束：防抖窗口由**用户平均输入间隔**导出，不能拍固定值；
Worker 里不能做 DOM（访问 `document` 直接抛错），渲染必须回主线程。
最后要对照两种线程模型——单 Worker 串行 vs 多 Worker 按分片并行——
各算一次**单次查询耗时**和**实现复杂度**，按这两项排序选型；
同一串按键重放两次，最终结果必须一致。

## 2. 三个交付数字（公式导出 + 实测 + ±20% 容差带）

| # | 结论 | 取值 | 导出 / 实测过程 | ±20% 容差带 |
|---|---|---:|---|---|
| 1 | 五万目录的传递方式 | **Transferable 所有权一次性转移**（定长打包 128 B/条） | `payload = 128 × 50 000 = 6 400 000 B = 6.10 MiB`；阈值 `TRANSFER_THRESHOLD_BYTES = 1 MiB`，`6.10 ≥ 1` → `mode='transfer'`。实测对象图 `v8.serialize` 体积 5 457 298 B（109.1 B/条），`structuredClone(50k 对象)` 中位 **66ms**（多次运行 60–260ms，随负载）；打包 ArrayBuffer 克隆中位 **4.2ms**；Transferable 交接往返中位 **0.18ms**；转移后主线程缓冲 `byteLength === 0`（detach 有测试钉死） | 阈值带 [0.8, 1.2] MiB；payload 是公式精确值 6.4 MB |
| 2 | 防抖窗口 `DEBOUNCE_MS` | **210 ms** | canonical 按键串 `mechanical` 的 9 个间隔 `[120,150,110,160,130,170,120,140,160]`，和 1260 → 平均 Ā = **140ms**；`D = clamp(round(Ā × 1.5), 120, 300) = 210ms`。序列内最大间隔 170 < 210，整串 10 键合并为 **1 次**查询（回放 `coalescedRuns=1`） | **[168, 252]**（175/200/250 等常见取法都在带内，机制结论不变） |
| 3 | 取消与丢弃规则 | **`seq-latest-only` + 每 2000 条块边界协作中止** | 规则见 §5；块粒度 `ABORT_CHUNK_RECORDS = 2000 = N/25`（4%）。全量目录实测：发查询后立即 cancel，串行取消往返中位 **12.3ms**、停止时已扫 **4000** 条（两个块内）；4 分片模型全分片取消中位 23.1ms、最大已扫 4000 | 块粒度带 [1600, 2400]；取消延迟为实测值，bench 每次重印 |

三个数都不是手写常量：`scenario.mjs` 导出 `transferConclusion / debounceConclusion /
cancelConclusion`，测试把公式输出、容差带和关键不变量一起钉死；bench 每次运行重新
测量并打印全部中间量。任何在容差带内的合理取法（窗口 180/200/240、阈值 0.8/1.2 MiB、
块 1600/2400）都不改变机制与选型结论。

### 2.1 为什么窗口是「平均间隔 × 1.5」再夹取

防抖是「最后一键之后等多久才算输入停下」。窗口小于典型击键间隔时，用户思考性停顿
会让一个词被切成多次查询；窗口太大（>300ms）结果出来得明显晚于按键，感觉迟钝。
取 `1.5 × Ā`：窗口约为一个正常间隔的 1.5 倍，连续输入（间隔围绕 Ā 波动）期间
每次按键都重置定时器，不会在词中间触发；末尾留一个半间隔的安静判定。
上下夹 `[120, 300]` 是工程护栏：打字极快（Ā≈10ms 的粘贴/自动填充）时至少等 120ms
让事件合并；打字极慢（Ā≫200ms）时窗口封顶 300ms，避免「等用户下一键」式的假防抖。
公式是纯函数 `debounceWindowFromTyping(gaps)`，真实控制器把每次 input 的时间戳
喂给同一个统计；测试覆盖了 canonical 值与两个夹取边界。

## 3. 传输：一次性转移，而不是每查询复制

### 3.1 载荷的精确写法

目录不是 5 万个零散对象直接 postMessage（那会走结构化克隆，序列化整个对象图：
实测 ~5.46 MB 线格式、中位 66ms 且与对象数量/字符串长度成正比），而是先编码成
一块定长跨步 `ArrayBuffer`（`catalog.mjs`）：

| 偏移 | 字段 | 槽宽 |
|---:|---|---:|
| 0 | `id`（u32 小端） | 4 B |
| 4 | `title`（UTF-8） | 64 B |
| 68 | `category`（UTF-8） | 16 B |
| 84 | `tags`（`a,b` UTF-8） | 24 B |
| 108 | `alias`（英文检索别名 UTF-8） | 20 B |

每条恰好 **128 B**，所以题面公式是精确乘法：`bytesPerRecord × recordCount`，
分片也能按记录区间直接切字节区间。Worker init 时 `decodeCatalogBuffer` 解一次成
内存索引，之后每个查询只发 `{seq, q, limit}` 几十个字节。

决策函数 `transferPlan`：`payloadBytes >= thresholdBytes` 即 `transfer`。
本目录 6.10 MiB ≫ 1 MiB，走 transfer：`postMessage(msg, [buffer])` 把 backing store
所有权移交给 Worker，发送方缓冲立即 detach（测试断言 `byteLength===0`），
全程没有序列化/反序列化、没有第二份目录内存。小载荷（如 12.8 KB 的测试目录）
自动走 clone，避免转移/分离的管理开销。

### 3.2 「全传过去」vs「只传查询、Worker 回主线程取」的取舍

题面给的取舍在本方案里的账是这样的：

| 方案 | 初始成本 | 每次查询 | 内存 | 往返 |
|---|---|---|---|---|
| 目录结构化克隆一次 | ~66ms + 5.46MB 序列化 | 只传 query | 主线程+Worker **两份** | 0 |
| **打包缓冲 Transferable 一次（选中）** | 交接 ~0.2ms、零复制 | 只传 query | **一份**（所有权在 Worker） | 0 |
| 只传 query，Worker 用时回主线程取数据 | 0 | 每次查询多一次 request/response 往返，且取数期间主线程要响应消息 | 省 Worker 侧目录 | **每查询 1 次往返**，且把主线程重新拖进数据路径 |

50k 候选是相对静态的目录（搜索场景典型：商品/文档/通讯录库，低频更新），
一次性传输的成本摊到整个会话可以忽略；而「Worker 回主线程取」把每查询的
延迟和主线程调度耦合回来，与「把计算移出主线程」的目标相悖。
若目录大到无法驻留 Worker（百万级、几十 MB），正确演进是分片/索引化或
SharedArrayBuffer，而不是每查询回取。

## 4. 顺序与取消：序号权威 + 协作中止（双保险）

协议（主线程 ↔ Worker）：

```
主 → W: init {stride,count,buffer}        （buffer 进 transfer 列表）
W → 主: ready {count,bytes}
主 → W: query {seq,q,limit}
主 → W: cancel {seq}                       （新一代触发时，对 prevSeq 发）
W → 主: result {seq,results,scanned,ms}   或 cancelled {seq,scanned} 或 error {seq,message}
```

三层防乱序/覆盖：

1. **会话层序号权威**（`createSearchSession`）：防抖到期才 `++currentSeq`，
   每次执行带 seq；结果回来时 `seq !== currentSeq` 直接计入 `drops` 且**不调用 render**。
   测试用受控 deferred 制造「seq2 先回、seq1 后回」，断言渲染 sink 只收到 seq2、
   `drops=[{seq:1,currentSeq:2}]`。
2. **客户端路由**（`createWorkerClient`）：回包按 `msg.seq` 找 pending Promise，
   终端消息（result/cancelled/error）即清理；旧代 Promise 照常 settle，不会悬挂。
3. **Worker 协作取消**（`search-worker-core.scanIndexAsync`）：扫描按 2000 条分块，
   每块后检查该 seq 的取消令牌，并 `await setImmediate` 让出事件循环——
   否则同步长扫描期间 cancel 消息根本没机会被处理。cancel 消息在让出点置位令牌，
   下一个块边界退出并回 `cancelled`。实测全量目录取消在扫到 4000 条时停止、
   往返中位 12–23ms，远小于完整扫描的 ~195ms。

为什么需要「真中止」而不只是丢结果：只靠序号丢弃时，旧查询的 300ms 扫描仍在
Worker 线程上跑完；用户快速连敲产生多代时，单 Worker 的 CPU 被旧代占满，
新一代排队/被拖慢。协作取消让 Worker 几乎立刻转向最新查询。
没有采用 `worker.terminate()` 硬杀+重建：那会丢掉已持有的目录、需要重新
transfer/编码 6.4MB 并付 Worker 启动成本（实测启动+init 数十毫秒），
对「取消后马上有新查询」的防抖场景反而更慢；块粒度协作中止把取消延迟
压在一个块（≈全扫的 4%）内，是更匹配的粒度。

分片模型下同一条 seq 扇出 S 个 Worker，各片回各自 top-20，主线程
`mergeShardResults` 拼接后按同一全序键重排取 top-20；分片按记录下标
不重不漏，每片返回 local top-K 时全局 top-K 必在并集中（有测试与 oracle 逐 id 比对）。
旧 seq 的分片回包随整代被序号规则丢弃，取消则向 S 个片各发一次。

## 5. DOM 边界与渲染

Worker 内核与入口源码经静态护栏测试：剥掉注释后不含 `document` / `window.` /
`dom-render` 引用。渲染唯一入口是主线程的 `renderResultsToContainer(container,
results, {query, doc})`：清空容器 → 建 `ul/li` → 标题/元信息全部走
`textContent`（候选数据不参与 HTML 解析，避免注入）。在没有 document 的
环境调用会显式抛错（测试 `assert.throws`），这正是题面反例的可执行版本：
若有人把渲染写进 Worker，浏览器里会直接 `ReferenceError: document is not defined`。
测试用假 document/容器验证了挂载结构与文本内容。

浏览器接线大致是：

```js
import { buildCatalog, encodeCatalogBuffer, STRIDE, RECORD_COUNT } from './worker/src/catalog.mjs';
import { createSearchController } from './worker/src/search-controller.mjs';

const catalog = buildCatalog();
const controller = await createSearchController({
  mode: 'serial',
  catalog: { buffer: encodeCatalogBuffer(catalog), stride: STRIDE, count: RECORD_COUNT },
  debounceMs: 210,                 // 生产中也可传 debounceWindowFromTyping(keystrokeGaps)
  container: document.querySelector('#search-results'),
});
const input = document.querySelector('#search-input');
input.addEventListener('input', () => controller.input(input.value));
// 页面卸载时 controller.destroy() 终止 Worker。
```

`search.worker.mjs` 是同构入口：Node 下接 `node:worker_threads`，
浏览器下接 `self.postMessage/onmessage`；打包器按目标平台解析即可。

## 6. 两种线程模型：单次查询耗时 × 实现复杂度

度量口径：同一固定 50k 目录、同一 canonical 查询 `mechanical`、同一评分内核；
真实 `node:worker_threads`（本机 16 核、Node 18.19）；warmup 1 次后 7 次，
报告端到端往返中位/p95（含扫描、IPC、top-20 回传；分片含扇出+合并）。
下表来自 `node worker/bench/search-report.mjs` 末次运行（机器负载较低时；
并行评测期间多次运行的区间另注）：

| 指标 | A：单 Worker 串行 | B：4 Worker 按记录分片 |
|---|---:|---:|
| 单次查询中位 / p95 | **195.3 / 234.8 ms** | **63.1 / 117.5 ms** |
| Worker 内扫描中位 | 192.8 ms | 各片 ~1/4 数据（端到端已含并行） |
| 相对加速 | 1× | **≈3.1×**（中位口径） |
| 取消往返中位 / 停止扫描量 | 12.3 ms / 4000 条 | 23.1 ms / 最大 4000 条 |
| 复杂度检查单加权 `complexityScore` | **7.5** | **29**（≈3.9×） |
| 进程/通道 | 1 / 1 | 4 / 4 |
| 扇出+合并 | 无 | 有（`Promise.all` + 全局重排） |
| 取消目标数 | 1 | 4 |
| 额外数据结构 | 无 | `encodeShards` + 分片缓冲 |

复杂度打分是透明检查单加权（进程/通道、协议消息类、扇出、合并、取消目标、
分片编码），不是主观「简单/复杂」；测试钉死 `serial=7.5 < sharded=29`。

**两项排序**（bench 打印 `model rank`）：

```
按 latencyMedianMs 升序：  1. sharded 63.1   2. serial 195.3
按 complexityScore 升序：  1. serial 7.5     2. sharded 29
```

**选型规则（事先固定，`selectThreadModel`，测试用合成指标双向钉死）**：
先过延迟可行性门 `latencyMedianMs ≤ QUERY_LATENCY_BUDGET_MS = 300ms`
（取题面性能面板那块同步计算的尺度——Worker 查询不应超过它要取代的那块计算）；
可行模型中取复杂度最低者；若都超门（例如低端 4 核笔记本、或 N 涨到几十万），
则取延迟最低的分片模型。本次实测 serial 195.3ms 在门内（多次运行区间
约 182–272ms，即便并行负载下也未破 300 中位），而复杂度只有分片的 ~1/4，
故 **choice = serial：单 Worker 串行**。

理由与边界（不过度结论）：

- 防抖把查询频率压到「每个输入停顿一次」，canonical 整串只产生 1 次查询；
  加上代际取消，单 Worker 永远在扫最新查询，吞吐受限在这个负载下不构成问题。
- 主线程阻塞这一原始故障已经被「任何 Worker 模型」消除：迁移前同内核主线程
  同步全扫中位 **224ms**（样本 204–264），期间帧/输入全堵；迁移后主线程每查询
  只剩 postMessage 与 20 条 DOM 挂载。
- 分片的 3× 延迟收益真实存在，但要付 4 进程、扇出合并、4 路取消和分片管理；
  它是明确的**升级路径**而非默认：当目标硬件上单 Worker 中位越过 300ms 预算
  （规则自动改选 sharded，有测试覆盖该分支），或查询模式变成高频/多查询并发时启用。
- 对照公平性：两模型用同一评分代码与同一数据；分片按记录下标均分、互不重叠；
  分片合并结果与单跑 oracle 的 id 序列逐位一致（bench 首次试验即校验，
  测试 `mergeShardResults` 与真实分片控制器双跑也校验）。本机 16 核对分片有利，
  4 核机器上加速比会低于 4，但「分片更快、更复杂」的排序不变。

## 7. 确定性：同一串按键重放两次结果相同

确定性由四层保证，且有测试/bench 双重验证：

1. **数据确定**：目录由固定种子 `mulberry32(0x20261203)` 生成，`buildCatalog()`
   两次 `deepEqual`；打包布局无填充随机字节之外的不确定性。
2. **评分确定**：模糊内核是纯函数，DP 转移只依赖字符与位置；排序是全序
   `(score 降序, id 升序)`，不依赖 `Object.keys`/Map 迭代之外的遍历顺序。
3. **回放确定**：canonical 轨迹用虚拟时钟（`createVirtualTimers`）驱动，
   时刻来自固定 gaps，没有真实定时器抖动、没有 `Math.random`/`Date.now` 进入排序键
   （`Date`/`performance` 只用于耗时统计）。
4. **跨线程同构**：Worker 跑的 `fuzzy.mjs` 与主线程 oracle 是同一模块；
   真实 Worker 返回的 id 序列与 `searchCandidatesSync` oracle 完全一致。

验证结果：虚拟回放两次的渲染签名均为 **`fnv1a-156cdf99`**，且等于 oracle 签名
（测试钉死该指纹）；真实控制器（真实 worker_threads + 真实定时器、压缩击键间隔）
把 `mechanical` 整串驱动两遍，串行两次与 4 分片一次的最终签名都等于小目录 oracle。

## 8. 需求 → 验证映射

| 题面要求 | 落地 | 验证 |
|---|---|---|
| 一字卡半秒、300ms 同步块、5 万条模糊匹配 | 同内核主线程基线实测中位 224ms；计算整体移入 Worker | bench `legacy-scan`；`measureLegacyScan` |
| 计算挪到工作线程 | `search.worker.mjs` + `search-worker-core.mjs`，真实 worker_threads 端到端 | 用例 27/28/29/30；bench 对照 |
| 五万条不能每次复制、一次性传、Worker 持有 | `encodeCatalogBuffer` 定长打包 + init 一次转移；Worker `index` 常驻 | 用例 11/27；bench `conclusion=transfer`；detach 断言 |
| 传输式子 `单条字节数×记录数`、超阈值转移所有权 | `transferPlan`：128×50000=6.4MB vs 1MiB → transfer | 用例 12；结论 1 测试 |
| 克隆序列化耗时与数据量成正比 | 对象图克隆 66ms/5.46MB vs 打包克隆 4.2ms vs 转移 0.18ms | bench `transfer-cost` 三行 |
| 乱序按请求序号丢弃过期 | session `currentSeq` 权威 + client 按 seq 路由 + drops 计数 | 用例 20/25 |
| 继续敲键时上一次计算能中止 | cancel 消息 + 2000 条块边界协作中止；新代先 cancel 再发新查询 | 用例 21/22/25/30；bench 取消行 |
| 防抖、窗口由平均输入间隔定 | `debounceWindowFromTyping(gaps)`，canonical Ā=140 → 210 | 用例 15/16/17/19；结论 2 |
| 太短没用/太长迟钝 | 系数 1.5 + [120,300] 夹取 + 轨迹合并为 1 次 | 用例 15/17/19 |
| 全传 vs 只传查询回取的取舍 | §3.2 定量对照；选中一次性转移 | DESIGN；代码选项保留注入点 |
| Worker 不能做 DOM、渲染回主线程 | `dom-render.mjs` 主线程 sink；worker 源码静态护栏；无 document 抛错 | 用例 26 + 静态护栏用例 23 |
| 单 Worker 串行 vs 多线程分片 | 两种真实模型各测延迟 + 复杂度打分 + 规则排序选型 | 用例 34/35；bench 模型排名行 |
| 三个数误差 ≤20% | 公式原值 + 容差带，测试钉死 | 用例 31/32/33 |
| 同串按键重放两次同结果 | 种子数据 + 全序排序 + 虚拟时钟双跑 + 真实控制器双跑 | 用例 18/29；bench determinism 行 |
| 不破坏仓库既有自检 | `worker/src/worker.mjs` 与原 11 例一字未改 | 全仓 `node --test`：307/0 |

## 9. 运行方式与文件

```bash
node --test                                                # 全仓 307 用例
node --test worker/test/worker.test.mjs                    # 原有 worker 10 例
node --test worker/test/search-scenario.test.mjs           # 本题 35 例
node worker/bench/search-report.mjs                        # 报告 + 断言（exit 0）
```

无第三方依赖，Node 18 可运行；浏览器侧用原生 `Worker` + ESM 入口，
或经打包器把 `search.worker.mjs` 作为 worker 产物。
