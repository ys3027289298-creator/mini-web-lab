# request

请求层：超时 / 取消 / 重试 / 并发限制 / 去重（`src/request.mjs` 原有 `createClient`，
行为与用例保持不变），以及面向「首屏 20 请求、浏览器并发 6」场景的确定性优先级队列：

- 优先级堆（关键 / 普通 / 后台）+ 低优先级老化提权（阈值由
  `高优先级平均到达间隔 × 队列深度` 导出，不是拍数）；
- 时间窗去重，窗口由接口 `Cache-Control` 策略导出，且只对幂等方法生效
  （两个相同 URL 的 POST 是两个独立动作，绝不合并）；
- 同一请求序列两次回放执行顺序逐拍一致；
- 两种队列架构对照：单一优先级堆 vs 按域名分队列，各算一次队头阻塞时长并排序选优。

```bash
node --test                                  # 跑全仓自检（223 个用例全绿）
node --test request/test/request-scenario.test.mjs   # 只跑本题场景用例（25 个）
node request/bench/queue-compare.mjs         # 校准三个数字 + 两种队列 HOL 对照（末尾断言）
```

## 三个交付数字（固定序列上由代码导出）

| 参数 | 值 | 来源 | ±20% 容差带 |
|---|---|---|---|
| 并发上限 | **6** | 题面：浏览器并发上限六（`CONCURRENCY_LIMIT`） | [4.8, 7.2] |
| 提权阈值 | **100ms** | 高优先级平均到达间隔 10ms × 峰值队列深度 10（`PROMOTE_THRESHOLD_MS`） | [80, 120] |
| 去重窗口 | **60000ms** | 重复接口 `/v1/cart/summary` 的 `Cache-Control: max-age=60`（`DEDUP_WINDOW_MS`） | [48000, 72000] |

实测队头阻塞时长：单一堆 **1548ms** vs 按域名分队列 **420ms** → 选
**按域名分多条队列**（详见 [`DESIGN.md`](./DESIGN.md)）。

## 最小用法

```js
import { createRequestQueue, PRIORITY } from './src/request.mjs';

const q = createRequestQueue({
  concurrency: 6,                 // 浏览器并发上限
  strategy: 'single-heap',         // 或 'per-domain'（按域名分队列，每域 6）
  promoteAfterMs: 100,            // 低优先级最长等待，超时进 AGED 带
  dedupWindowMs: 60_000,          // 默认去重窗口（可被单请求 cacheControl 收紧）
  clock: () => Date.now(),        // 测试可注入假时钟
});

// priority / cacheControl 既可放第三参，也可写在 spec 对象里
await q.request(
  { method: 'GET', url: 'https://api.shop.test/v1/products/p-1001', priority: PRIORITY.CRITICAL },
  ({ signal }) => fetch(url, { signal }),
);

// 相同 URL 的幂等 GET：in-flight 合并 + 窗口内返回缓存；POST 永远独立执行
await q.request({ method: 'POST', url: 'https://api.shop.test/v1/orders' }, placeOrder);
```

## 文件

- `src/request.mjs`：原 `createClient`（不变）+ `PriorityHeap`、幂等门、
  缓存策略窗口推导、`createRequestQueue`（两种策略 + 老化 + 去重）。
- `src/scenario.mjs`：20 条固定请求序列、虚拟时钟确定性回放引擎、
  阈值校准、两架构 HOL 对照与选择。
- `test/request.test.mjs`：原有 8 个基础用例。
- `test/request-scenario.test.mjs`：本题 25 个场景用例（数字钉死、老化、
  去重边界与 POST 反例、双跑确定性、HOL 对照、真实客户端行为、bench 子进程）。
- `bench/queue-compare.mjs`：可执行报告 + 不变量断言（退出码非 0 即破坏）。
- `DESIGN.md`：完整设计推导、度量定义、对照数据与验证记录。
