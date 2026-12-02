# virtual

消息列表的虚拟滚动核心。`node --test` 跑自检，`node virtual/bench/virtual-replay.mjs`
跑 3000 条消息的对照报告（退出码 0 表示全部对照检查通过）。

## 解决的问题

三千条消息全量渲染时，每滚一帧都在重新算所有项的位置，三千个 DOM 节点全在，
掉帧到滑一下等半秒。改成只渲染可视区加缓冲区，并且处理消息高度不固定
（图片、引用、长文本差好几倍）的问题。

## 三个结论（口径与题面一致，容差两成）

1. 可视范围怎么算：不能用 `scrollTop / 行高`（等行高才成立）。先维护每项的
   高度表（估算值 + 实测回填值），生成前缀偏移 `prefix[i]`，用二分找到
   `firstVisible = indexAtOffset(scrollTop)` 和 `lastVisible = indexAtOffset(scrollTop + viewportH)`，
   再上下各扩 `bufferRows` 行得到渲染区间 `[start, end)`。滚动帧只有 O(log n)
   二分和 O(渲染项数) 的定位，不重算全部项。
2. 缓冲行数：`bufferRows = ceil(一帧内能滚过的最大距离 / 行高)`。标准场景里
   轨迹单帧最大位移 480px、标称行高 80px，得 `DEFAULT_BUFFER_ROWS = 6`
   （视口上下各 6 行）。`recommendBufferRows` / `bufferRowsFromTrajectory`
   是这个公式的实现，换轨迹和行高直接重算，不是写死的魔数。
3. 高度修正的时机：先按估算高度渲染；测量（ResizeObserver、getBoundingClientRect、
   图片 load）结果在同一帧内批量 `measure` 回填高度表、重建前缀，并立刻做锚定修正
   `newScrollTop = 锚点新顶部 - 锚点原视口相对位置`，下一帧规划就用新偏移。
   修正延迟口径是 0 帧（帧预算 16.67ms），没有定时器延迟，也不会每帧重测全部项。

锚定保证记住的“当前可见第一项”在高度变化后仍停在视口同一位置，滚动不跳。
图片这类异步高度变化的反例，给图片按已知宽高比预留固定占位
（`aspectPlaceholderHeight`），加载完成时实测高度等于占位，不产生高度差，
也就不会连续触发锚定抖动。`scenario.mjs` 里有有占位/无占位两组对照：
无占位时 630 张图分散加载触发 486 轮修正，有占位时图片修正轮次为 0。

确定性：核心是纯数据控制器，不碰 DOM、时钟、随机数。`replayScrollTrajectory`
重放同一段轨迹两次，逐帧渲染项集合完全相同；`bench` 打印
`determinism: same-rendered-sets=true`，连跑两次 grep 该行一致。

## 主要导出

- 固定行高基础版（原有接口，行为不变）：`visibleRange`、`totalHeight`、
  `estimateOffset`、`adjustScrollForInsert`。
- 动态引擎：`dynamicVisibleRange`、`bruteForceRange`（O(n) 对照实现）、
  `prefixOffsets`、`indexAtOffset`、`VariableHeightLayout`、
  `createVirtualScroller`（`plan/scrollTo/scrollBy/measure`）、
  `anchorScrollTop`、`aspectPlaceholderHeight`。
- 缓冲与容差：`recommendBufferRows`、`bufferRowsFromTrajectory`、
  `trajectoryMaxFrameDelta`、`maxFrameDistanceFromDeltas`、`withinTolerance`、
  常量 `NOMINAL_ROW_H=80`、`DEFAULT_MAX_FRAME_SCROLL_PX=480`、
  `DEFAULT_BUFFER_ROWS=6`、`FRAME_MS`、`TOLERANCE`。
- 重放：`replayScrollTrajectory`、`sameRenderedSets`。
- 标准场景与对照报告：`src/scenario.mjs`（`createMessages`、`createDeltas`、
  `runFullReplay`、`buildReport`、`CANONICAL`），
  可执行报告在 `bench/virtual-replay.mjs`。

## 接到真实 DOM

```js
import { createVirtualScroller } from './virtual.mjs';

const scroller = createVirtualScroller({
  total: messages.length,
  viewportH: viewport.clientHeight,
  estimates: messages.map((m) => m.estimateH), // 图片项传宽高比占位高度
});

viewport.addEventListener('scroll', () => {
  scroller.scrollTo(viewport.scrollTop);
  render(scroller.plan().items); // 每项用 item.topInViewport 做 translateY
});

const ro = new ResizeObserver((entries) => {
  scroller.measure(entries.map((e) => ({
    index: Number(e.target.dataset.index),
    height: e.contentRect.height,
  })));
  viewport.scrollTop = scroller.scrollTop; // 锚定修正后的位置
  render(scroller.plan().items);
});
// 渲染出的每项 observe 一次；图片用 aspect-ratio 占位盒，加载后尺寸不变。
```

Node 自检不依赖浏览器：所有测量结果都由调用方以数据传入，测试与 bench
直接驱动同一套逻辑。
