# worker

Web Worker 主题模块。原有 `createWorkerPool`（消息队列 / 并发上限 / 失败传播）、
`transfer`、`classify` 与 `test/worker.test.mjs` 保持不变。

本题（五万候选模糊搜索卡顿）在同一目录下新增一套可直接接入搜索框的
「目录一次性转移 + 自适应防抖 + 序号丢弃 + 协作取消」实现：

| 文件 | 职责 |
|---|---|
| `src/fuzzy.mjs` | 确定性模糊匹配内核（DP 子序列 + 词首/连续奖励）、排序全序、分片合并、结果签名；主线程/Worker 同一份代码 |
| `src/catalog.mjs` | 固定种子生成 50 000 条候选、128B 定长跨步二进制打包/解包、`transferPlan` 传输决策（`bytesPerRecord × count` vs 1 MiB 阈值）、分片编码 |
| `src/search-worker-core.mjs` | Worker 消息内核：持有目录、分块异步扫描、块边界协作取消；不引用任何 DOM |
| `src/search.worker.mjs` | Worker 入口，适配 Node `worker_threads` 与浏览器 `Worker` |
| `src/worker-client.mjs` | 主线程协议客户端：init 转移、按 seq 查询/取消、回包路由；真实 Node 传输 + 内存假传输 |
| `src/search-session.mjs` | 防抖窗口标定（平均击键间隔 × 1.5，夹 [120,300]ms）、可注入虚拟时钟、序号权威状态机 |
| `src/search-controller.mjs` | 控制器：`serial` 单 Worker 与 `sharded` 多 Worker 分片两种模型，接线防抖/取消/渲染 |
| `src/dom-render.mjs` | 主线程 DOM 渲染 sink（Worker 内无 document，渲染必须回主线程） |
| `src/scenario.mjs` | 固定按键轨迹、三个结论的公式标定、真实双模型延迟对照、复杂度打分与选型规则、双跑确定性回放 |
| `bench/search-report.mjs` | 可复现报告 + 末尾硬断言：`node worker/bench/search-report.mjs`（退出码 0） |
| `test/search-scenario.test.mjs` | 35 个场景用例：公式/容差带、乱序丢弃、取消、真实 Worker、双跑一致性、选型规则 |

运行：

```bash
node --test                                      # 全仓自检（307 用例）
node --test worker/test/search-scenario.test.mjs # 本题 35 用例
node worker/bench/search-report.mjs              # 数字 + 对照 + 断言
```

三个交付数字（本机实测，详见 `DESIGN.md`）：

1. 数据传递：128 B/条 × 50 000 = 6 400 000 B（6.10 MiB）≥ 1 MiB 阈值 →
   **Transferable 所有权一次性转移**，Worker 持有目录，查询只传字符串。
2. 防抖窗口：canonical 击键间隔均值 140ms × 1.5 → **210ms**（±20% 带 [168,252]）。
3. 取消/丢弃：**只渲染 `seq === currentSeq` 的最新代**；新代触发即 `cancel(prevSeq)`，
   Worker 每 2000 条（N/25）在块边界中止；过期回包计数丢弃。

同一段按键串重放两次的最终结果签名一致（`fnv1a-156cdf99`）。
