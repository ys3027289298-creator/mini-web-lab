# 报表一致性的三个基准：全局归一化、字体就绪信号、按标识配色

对应实现：

- `chart/src/report.mjs` —— 全部纯函数：全局归一化、字体就绪判定、稳定配色注册表、
  聚合取舍、画布/SVG 成本与质量对照、`buildChartModel` 统一出口（原有
  `chart.mjs` 的刻度/映射/下采样与全部旧测试保持不变）。
- `chart/src/scenario.mjs` —— 本题的「可执行规格」：8 个维度的固定数据、
  两个筛选视图、24 次字体就绪采样、两种来源返回顺序、两种渲染规模；
  三个交付结论全部由公式/规则导出。
- `chart/test/report.test.mjs` —— 36 个用例，钉住三个数字、±20% 容差带、
  反例分支与「同一份数据渲染两次结果不变」。
- `chart/bench/report.mjs` —— 可复现报告 + 末尾硬断言：
  `node chart/bench/report.mjs`（退出码 0）。

全量自检：`node --test`（308 个用例全部通过，含 chart 模块 48 个）。

## 1. 问题复盘

同一个报表两个人看，柱子高度不一样；数据一致，差在归一化。柱高按「最大值
归一」，而最大值取的是**当前可见的数据点**。两人的筛选条件不同、可见点不同，
同一根柱子的相对高度就不同。统一的正确式子是

```
ratio      = value / globalMax(dataset)
barHeight  = ratio * plotHeight
```

基准 `globalMax` 由**整个数据集**定出，视图只决定画哪些柱子，不决定柱子多高。
canonical 数据里统一后德国（4320）在「全部」与「筛掉北美等三项」两个视图下
都是 `4320 / 9280 = 0.465517`；而按可见最大值归一，在第二个视图里会变成
`4320 / 8640 = 0.5`——同一根柱子凭空长高 7.4%。

## 2. 三个交付数字（±20% 容差带）

| # | 结论 | 取值 | 导出方式 | ±20% 容差带 |
|---|---|---:|---|---|
| 1 | 归一化基准：整份数据的全局最大值 `GLOBAL_MAX` | **9280** | 8 个维度总额的最大值（北美 9280）。两个视图的可见最大值分别是 9280 / 8640，固定基准后德国柱高两视图都是 0.465517 | [7424, 11136] |
| 2 | 字体就绪判定：等 `document.fonts.ready` 信号 + 逐字体 `check`，取 p95 | **1188 ms** | 24 次会话「ready 触达 → 每个字体面 check 通过」的间隔，最近秩 p95。固定延时 600/900ms 分别只覆盖 83%/92%，尾部必漏；1200ms 才覆盖 p95 | [950.4, 1425.6]（兜底上限 2376ms，不参与判定） |
| 3 | 配色映射：按维度标识映射到固定色板槽位 | **8 槽** | dataviz 技能默认分类色板（浅/深各一套，校验脚本相邻 CVD ΔE ≥ 8、正常视觉 ΔE ≥ 15 通过）。返回顺序变化时按位置换色 8 次、按标识换 0 次；第 9 个维度折到 Other | [6.4, 9.6] → 整数 8 |

三个数都不是手写常量：`scenario.mjs` 在模块加载时调用 `globalMax` /
`fontReadyP95` / `buildColorRegistry` 算出 `CONCLUSIONS`，测试把导出值、
公式复算值与容差带一起钉死。

### 2.1 结论 1：为什么基准是全局最大值

对比 `BASELINE_COMPARISON`：

| | 全部视图（可见最大 9280） | 筛选视图（可见最大 8640） |
|---|---:|---:|
| 德国 4320，按全局基准 | 0.465517 | 0.465517 ✅ |
| 德国 4320，按可见最大值 | 0.465517 | 0.500 ✗ |

`normalizeSeries(values, baseline = globalMax(values))` 保留「整份数据」的默认，
`normalizeByVisibleMax` 作为被否定的基线留在模块里，并有专门用例复现「同一根
柱子换高度」。`buildChartModel` 的基准参数独立于 `visibleIds`，因此筛选后
`baseline` 不变，也是「同一份数据渲染两次结果相同」的一部分。

### 2.2 结论 2：为什么用信号而不是固定延时

`waitForFonts(fontSet, faces)` 的契约：`fontSet` 必须是**浏览器的 `FontFaceSet`
形状**——`ready` 是 Promise、`check(face)` 是布尔。步骤：

1. `await fontSet.ready`（页面上字体集加载完成的信号，包含所有已发起但尚未完成
   的字体加载；不是网络请求，也不是页面 `load` 事件）；
2. 对导出要用的每个字体面调用 `fontSet.check(face)`，任一未就绪就返回
   `ready:false` 与 `missing` 清单，**不导出**；
3. 全部通过才继续走离屏画布/导出流程。

没有 `ready` Promise 的近似对象会被 `TypeError` 拒绝，而不是回退成定时器——
固定延时永远无法证明「字体真的就绪」。`fontWaitCapMs = 2 × p95` 只是兜底：
样本 p95 为 1188ms，上限 2376ms；它不改变判定，只防止异常环境无限等待。
24 个采样中固定延时的覆盖率表（`fixedDelayCoverage`）见 bench 输出。

### 2.3 结论 3：为什么是 8 槽、按标识而非位置

- **按位置配色**（错误基线）：颜色取自当前返回顺序的下标。数据源某些时段
  返回维度顺序不同——`dim-na` 在顺序 A 里是第 1 个（`#2a78d6`），顺序反转后
  是最后（`#e34948`）；12 个维度里换了 8 个颜色，刷新两次两种配色。
- **按标识配色**：`buildColorRegistry(全部维度目录)` 用稳定散列
  （FNV-1a 32 位）把每个维度标识映射到固定槽位，冲突线性探测。同一维度目录
  无论来源顺序如何，注册表完全一致；返回顺序变化换色 **0** 次。
- **筛选不重着色**：注册表按数据源维度目录建，不按当前可见集合建。若按可见
  集合重建，冲突消解会挪动 4–5 个幸存维度的槽位（`FILTER_STABILITY` 给出反例
  清单），这正是题面「筛选条件不同颜色跟着变」的近亲错误。
- **不循环**：色板只有 8 槽，第 9 个维度折到 `Other`（`#898781` 灰），绝不
  生成或循环第 9 种颜色。8 个汇总维度正好用满色板。

色板来自 dataviz 技能的默认分类色板（`references/palette.md`），已用
`validate_palette.js` 在浅色 `#fcfcfb` 与深色 `#1a1a19` 背景上复验：浅色
相邻 CVD ΔE 9.1、正常视觉 19.6；深色 8.4 / 19.3；对比度浅色有 3 槽进入
「需辅助标签」区间、深色全部 ≥ 3:1，因此图例与直接标签是必须的（见 §5）。
深色列是同一批色相为深色背景重新取步，不是另一套色板。

## 3. 聚合策略取舍：按变化频率定

`chooseAggregation({ updateIntervalMs, viewSessionP50Ms })`：

- 数据变化间隔 **短于** 一次查看会话（例：30s 源 vs 4min 会话）→ `realtime`，
  TTL 0：预聚合的缓存还没被第二次查看复用就已过期，只剩过期风险。
- 变化间隔 **不短于** 会话（canonical：15min 源 vs 4min 会话）→ `precomputed`，
  TTL = 变化间隔（900000ms），最多过期一个间隔。

这不是拍「5 分钟」，而是比较两个由数据源与用户行为测得的量。TTL 取变化间隔
而非更长，保证缓存不会比源数据旧超过一个同步周期；`aggregateByDimension`
按标识分组、与行序无关，同输入同输出。

## 4. 画布 vs SVG：各算一次，按质量后耗时排序

成本是确定性线性模型（`CANVAS_COST` / `SVG_COST`，以点数为自变量）：

```
画布 总耗时 = renderBase + renderPerPoint·N  +  exportBase + exportPerMegapixel·像素数
矢量 总耗时 = renderBase + renderPerPoint·N  +  exportBase + exportPerPoint·N
```

质量：矢量恒为 1（与分辨率无关）；画布 = `min(1, exportScale / requiredScale)`。

`compareRenderers` 的排序键：**导出质量先过线（正确性），质量相同再比总耗时
（性能），最后按后端名稳定裁决**。两种规模的结果：

| 规模 | 画布总耗时（质量） | 矢量总耗时（质量） | 选中 |
|---|---:|---:|---|
| 500 点，2× | 27.4 ms（1） | 7.85 ms（1） | 矢量 |
| 50000 点，2× | 34.9 ms（1） | 92 ms（1） | 画布 |
| 500 点，1×（低于要求） | 27.4 ms（**0.5**） | 7.85 ms（1） | 矢量 |

这就是题面的取舍：少点时矢量既清晰又不慢；点多时矢量逐点序列化成为瓶颈，
画布胜出；画布若导出倍率不够（1× < 要求的 2×），质量不过线，无论多快都排在
矢量之后。成本常数是模型参数，不是实测常量——同一份数据上的两次估算与
排序结果完全确定，可复现。

## 5. 落地用法

```js
import {
  buildColorRegistry, colorForDimension, buildChartModel, waitForFonts,
} from './chart/src/report.mjs';

// 1) 归一化：基准取整份数据，不看 visibleIds
const series = rows.map((r) => ({ id: r.dimId, label: r.label, total: r.total }));
const model = buildChartModel(series, visibleDimIds); // baseline = 全局最大
// bar.heightPx 在两个筛选视图里对同一维度相同

// 2) 配色：注册表按「数据源维度目录」建一次，缓存复用
const registry = buildColorRegistry(allDimensionIds);
const color = colorForDimension(registry, dimId); // 与返回顺序无关

// 3) 导出前等字体信号（浏览器里传 document.fonts）
const { ready, missing } = await waitForFonts(document.fonts, [
  '700 20px "Report Sans"', '400 14px "Report Sans"',
]);
if (!ready) throw new Error(`字体未就绪: ${missing.join(', ')}`);
```

图例与直接标签：浅色色板有 3 个槽位低于 3:1 对比度，图例 ≥ 2 个系列时始终
出现，≤ 4 个系列同时直接标注，保证身份不只靠颜色。
