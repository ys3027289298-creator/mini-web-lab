# build

打包实验室：依赖拓扑排序、循环检测、gzip 体积估算，以及**按网络条件定粒度的路由代码分割
规划器**。完整推导与参考场景数字见 [DESIGN.md](./DESIGN.md)。

`node --test` 跑全部自检（本模块 22 项；全仓 211 项）。

## 三个结论数（默认网络：10 Mbps / 100ms，HTTP/2）

1. **分割粒度 125 KB/块**（硬上限 250 KB）：`g* = 带宽 B × 单次握手耗时 t`，
   来自题给等式 `N·t = M/B` 代入 `N = M/g` 的相等点；弱网 30 KB、HTTP/1 冷连接 375 KB。
2. **公共依赖策略 `runtime-shared-on-demand`**：被 ≥2 条路由闭包引用且 ≥20 KB 的模块
   抽运行时单例 `shared` 块、按需加载、不进首屏 vendor；共享块按路由亲和簇分组并受
   `2g*` 上限约束，防止多处动态引用归并成大 chunk；<20 KB 的小共享允许随路由复制。
3. **首屏体积上界 700 KB 原始（gzip ≈ 209 KB）**：参考图（3.03 MB 主包、三个图表库
   1.35 MB）规划后首屏实测 654 KB / 4 请求，图表代码全部在懒加载路由块；整包 16 块。

同一依赖图构建两次结果 `deepEqual`（模块按名排序、无随机数、全序确定性装箱）。

## 用法

```js
import { planChunks, buildReferencePlan, optimalChunkBytes } from './src/build.mjs';

optimalChunkBytes('typical-h2'); // 125000

const plan = buildReferencePlan();   // 题述参考场景
console.log(plan.firstScreen);     // { chunkCount:4, bytes:654000, gzip:209280, ok:true, ... }
console.log(plan.chunks);           // 16 个确定性分块
console.log(plan.warnings);         // 超大单模块（echarts/d3）的子路径拆分建议

const mine = planChunks(modules, {
  network: { bandwidthBps: 1_600_000, handshakeMs: 150 }, // 任意网络条件
  entry: ['app-shell'],
  routes: { home: ['home-page'], dashboard: ['dash-page'] },
  firstScreenRoutes: ['home'],
});
```

也可单独跑复算脚本：`node build/bench/plan-report.mjs`。

## 文件

- `src/build.mjs` — 拓扑/环/gzip + 粒度模型 + `splitChunks` + `planChunks` 规划器 + 参考图
- `test/build.test.mjs` — 原有自检（9 项）
- `test/build-scenario.test.mjs` — 粒度公式、确定性、三数钉值、策略与反例（13 项）
- `bench/plan-report.mjs` — 参考计划报告
- `DESIGN.md` — 公式推导、取舍表、分块表与验收说明
