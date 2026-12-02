# chart

图表刻度/坐标映射/下采样，以及报表一致性：固定归一化基准、字体就绪判定、
按维度标识配色、聚合策略取舍、画布/SVG 渲染方案对照。

## 自检

```bash
node --test                       # 仓库全部模块
node --test chart/test/           # 仅 chart 模块
node chart/bench/report.mjs       # 三结论可复现报告 + 末尾断言（退出码 0）
```

## 主要导出

`src/chart.mjs`（原有，未改）：`ticks`、`scaleY`、`scaleX`、`downsample`。

`src/report.mjs`（新增）：

- 归一化：`globalMax`、`normalizeValue`、`normalizeSeries`、
  `normalizeByVisibleMax`（错误基线，留作对照）、`barHeight`。
- 字体就绪：`waitForFonts`、`percentileNearestRank`、`fontReadyP95`、`fontWaitCap`。
- 配色：`PALETTE_LIGHT`、`PALETTE_DARK`、`PALETTE_SLOTS`（8）、`stableHash`、
  `slotForId`、`buildColorRegistry`、`colorForDimension`。
- 聚合：`chooseAggregation`、`aggregateByDimension`。
- 渲染方案：`estimateCanvas`、`estimateSvg`、`canvasExportQuality`、`compareRenderers`。
- 出图：`buildChartModel`。

## 场景规格

`src/scenario.mjs` 固定 8 个维度的销售数据、两个筛选视图、24 次字体就绪采样、
两种来源返回顺序与两种渲染规模；三个交付结论（基准 9280、字体就绪 p95 1188ms、
色板 8 槽）全部由公式/规则导出。设计推导与容差带见 [`DESIGN.md`](./DESIGN.md)，
可执行验收见 `test/report.test.mjs`。
