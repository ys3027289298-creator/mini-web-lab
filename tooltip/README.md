# tooltip

提示气泡模块。定位、指针事件策略、滚动跟随、延迟显示与文本截断全部在 `src/tooltip.mjs`，无外部依赖。

跑自检：

```bash
node --test tooltip/
# 或仓库根目录跑全部模块
npm test
```

## 定位规则

`place(anchor, tip, viewport, { gap = 6, padding = 0 })` 是纯函数，返回 `{ x, y, side, direction, gap, budgets, clamped, overflow }`，旧的 `{ x, y, side }` 字段与原有断言保持兼容。

方向尝试顺序是固定的 `DIRECTION_ORDER = ['top', 'bottom', 'left', 'right']`：

1. 先算上方：容器在锚点上方的剩余空间 `remaining = anchor.y - bounds.y`，可用空间 `available = remaining - tip.h`。`available > 0`（差为正）才放 `top`，提示在锚点正上方居中。
2. 上方差值不为正，再算下方：`remaining = boundsBottom - (anchor.y + anchor.h)`，同样用 `available = remaining - tip.h > 0` 判定，命中则翻到 `bottom`。
3. 垂直方向选定后，水平方向做左右夹紧：居中横坐标夹进 `[bounds.x + padding, bounds.x + bounds.w - padding - tip.w]`，纵坐标做同样的边界收敛。贴底边又贴左边的宽提示（上方放得下但居中会溢出左侧）因此被夹回视口内。

四个方向的完整空间账由 `directionBudgets(anchor, tip, viewport, { gap })` 给出，每个方向含 `remaining`（容器剩余空间）、`size`（提示尺寸）、`available`（剩余减尺寸的差）、`fits`（差是否为正）。判定只依据这个差，不依据元素坐标是否小于某个阈值。提示本身比容器还宽时夹紧无法完整容纳，返回 `overflow.x/overflow.y = true`，不假装放得下。

## 指针事件

提示浮在页面上，夹紧后仍可能与相邻元素的可点区域重叠。处理依据是「提示是否需要被点击」，由内容里有没有链接或按钮决定：

- `contentHasInteractive(content)` 识别 `a[href]`、`button`、`[role="button"]`、`[role="link"]`、`input[type=button|submit]`、`[onclick]`，也接受 DOM 节点、节点数组和 `{ links, buttons, interactive }` 描述。
- `pointerEventsPolicy(content)` 对纯展示内容返回 `'none'`，提示不接收指针事件，重叠区域的点击落到下面的相邻元素；对含链接或按钮的内容返回 `'auto'`，控件保持可点击，定位夹紧保证提示整体留在视口内、不被裁掉。

DOM 控制器把策略写进 `tip.style.pointerEvents` 与 `data-interactive`。

## 滚动跟随

提示只在打开时算一次坐标、之后不重算，滚动后就会指向错误位置。模块给出两种策略，由 `resolveScrollPolicy({ needsComparison, closeOnScroll })` 定夺：

- 提示信息需要边看边比（`needsComparison: true`）时不能关闭提示，策略强制为 `follow`：滚动事件触发 `createScrollFollower` 的 `requestReposition`，按帧合并（`requestAnimationFrame`，常量 `FRAME_INTERVAL_MS = 16`），每一帧用 `target.getBoundingClientRect()` 的最新布局重新跑一遍 `place`。
- 不需要比较时可以选 `closeOnScroll: true`，滚动即关闭提示，实现最省、不会出现错位。

定位计算是纯函数，滚动时序里的调度器与时钟都可以注入。`replayScrollPositions(script, { anchorDocument, tip, viewport })` 是重放预言机：输入一串绝对滚动状态，逐帧把文档锚点换算成视口锚点再调用 `place`。同一串滚动脚本重放两次，位置序列逐字段相同；`tooltip/test/tooltip-controller.test.mjs` 用假 DOM 把控制器的滚动监听、帧合并、文档坐标换算和销毁清理跑了两遍并与预言机对照。

## 挂载方式的取舍

| 方案 | 实现成本 | 抗裁切能力 |
| --- | --- | --- |
| 提示作为锚点容器的子节点，`position: absolute` 按父级坐标定位 | 低：不用建挂载点、不用管层级和坐标换算 | 弱：祖先的 `overflow: hidden/auto/scroll` 会裁掉提示，祖先的 `transform/filter` 还会改变包含块；底部元素常处在滚动容器里，正好踩中 |
| 挂到根节点层（`document.body` 下的 `data-tooltip-layer`，`position: absolute`，`z-index: 10000`），坐标用 `getBoundingClientRect()` 的视口坐标加 `scrollX/scrollY` 换算成文档坐标 | 高：要建层、管层级、做坐标换算、接滚动重算与销毁清理 | 强：提示脱离所有业务容器的溢出与变换，只受视口夹紧约束 |

两项排序时抗裁切是这个题目的硬约束（提示必须完整出现在屏幕内），实现成本是一次性的，所以 `createTooltipController` 采用根节点层方案。层本身 `pointer-events: none` 且零尺寸，不挡页面；每个提示按内容策略单独设置指针事件。

## DOM 用法

```js
import { createBrowserTooltip } from './src/tooltip.mjs';

const tip = createBrowserTooltip(
  document.querySelector('[data-tip]'),
  '这是纯展示说明，滚动时跟随锚点重算位置',
  { gap: 6, showDelay: 200 },
);
// 含链接的内容会自动得到 pointer-events: auto
const interactive = createBrowserTooltip(
  document.querySelector('[data-help]'),
  { html: '更多说明见 <a href="/docs">文档</a>' },
  { needsComparison: true }, // 边看边比：滚动不关闭，只跟随
);
tip.destroy();
interactive.destroy();
```

`createTimer`（进入延迟、离开立即隐藏、强制隐藏）与 `truncate`（超长截断加省略号）保持原行为。

## 三个结论

1. 方向尝试顺序：上优先，上方空间差不为正再下，最后对水平方向左右夹紧；放得下的判据是 `剩余空间 − 提示尺寸 > 0`。
2. 指针事件处理：纯展示 `pointer-events: none`（点击穿透相邻元素），含链接或按钮 `pointer-events: auto`（可交互且不被裁切）。
3. 滚动重算时机：默认每个滚动事件请求重算、按 16ms 帧合并后用最新矩形纯重算；需要边看边比时强制跟随，不需要时可滚动即关闭；同一滚动序列重放两次位置一致。
