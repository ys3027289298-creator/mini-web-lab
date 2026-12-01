# reorder

列表拖拽排序的重排策略与位置动画补偿。纯逻辑、零依赖、Node ESM，`node --test reorder/test/` 跑自检。

它补上 `vdom` 里 `diffChildren` 缺的两步：**重合率闸门**（是不是同一批数据）与 **LIS 最小移动计划**（哪些节点要挪、挪几次），并配套 `flip.mjs` 做 FLIP 动画补偿，保证移动路径下 DOM 节点不重建、过渡不断。

## 问题链路

1. 用数组下标当 `key`：前移一项后后面所有下标全变，diff 把整表判成内容变化 → 整片 DOM 重建，过渡动画随节点销毁而断。
2. 换成稳定 id 后能认出「同一个项换了位置」，但同层 diff 只产出 `{ index, patch }`，不产出移动指令；渲染方若按位置复用 DOM，仍然只能重建。
3. 支持移动需要：按稳定 id 对齐旧/新顺序 → 对「新顺序中各 id 的旧下标」求最长递增子序列（LIS）→ LIS 内的节点保持不动，序列外每个节点恰好移动一次（最少移动数 `m = k − L`，经典上界 `n − L`）。
4. 但切换筛选条件可能是全新一批数据：重合率低、LIS 短，按移动路径会产生大量搬迁与 FLIP 编排开销，不如整体重建。所以移动前要先过**重合率闸门**，并用成本比做第二道闸。

## 策略：双闸决策

设旧 id 序列 `O`、新 id 序列 `N`，`k = |O ∩ N|`，`n = max(|O|, |N|)`。

- 重合率 `r = k / n`（相对较长列表；另输出 Jaccard `k / |O ∪ N|` 辅助判断）。
- 重合率阈值 **`τ = 0.6`**（`DEFAULT_OVERLAP_THRESHOLD`，推荐工作区间 0.5–0.75）。

| 条件 | 策略 | 视觉处理 |
| --- | --- | --- |
| `r ≥ τ` 且 `m ≤ ρ` | **move**：LIS 锚点不动，序列外节点按计划 `insertBefore` 搬迁 | 全部存活节点走 FLIP 滑动；新增 enter、删除 exit |
| `r < τ`（`reason: overlap-below-threshold`） | **rebuild**：判定为筛选/数据集切换，整体替换 | 容器或行级淡入/位移进入、淡出退出，不做跨位 FLIP |
| `r ≥ τ` 但 `m > ρ`（`reason: move-budget-exceeded`） | **rebuild**：移动代价超过一次重建 | 同上（成本兜底） |

其中成本比阈值（移动预算）：

```
ρ = C_rebuild / C_move
```

- `C_rebuild`：整表重建一次的代价（销毁 + 创建/挂载 n 行 + 布局），实测 `performance.now()` 或估为 `n · c_row`。
- `C_move`：搬一个已有节点并做一次 FLIP 的主线程代价（一次 `insertBefore` + 前后两组 rect 读取 + transform 提交）。
- 移动路径的建模代价是 `m · C_move`，重建是 `C_rebuild`；`m ≤ ρ` 时移动路径在成本上不劣于重建。拖拽单一项时 `m = 1`（无论拖多远），几乎总是过闸；完全逆序才会 `m = k − 1` 逼近上限。

`τ` 与成本比的标定关系（`calibrateThreshold`）：令单行重建/单次移动比 `α = C_rebuild / (n · C_move)`，经验曲线 `τ = clamp(0.95 − 0.1·log2(α), 0.4, 0.85)`：`α=2 → 0.85`，`α=4 → 0.75`，`α=10 → 0.618`（对应默认推荐值 0.6），`α=32 → 0.45`。

| 行类型 | α（典型） | 建议 τ | 取向 |
| --- | --- | --- | --- |
| 纯文本轻行 | 1–2 | 0.85 | 重建便宜、FLIP 布局贵 → 门槛调高，多重建 |
| 普通组件行 | 4 | 0.75 | 介于两者之间 |
| 卡片/含图片/有状态行 | ≈10 | 0.6（默认） | 重建贵、保留节点价值高 → 放宽走移动 |
| 重型富组件 | ≥32 | 0.45 | 尽量保节点、走移动 |

旋钮方向（注意两个阈值语义相反）：

- **重合率下限 τ** 是「进入移动路径的入场券」：**调高 → 更保守、更多重建但安全**（不易把筛选切换误判成同批重排）；**调低 → 更激进、更多移动**，部分重合的数据集切换也会走 FLIP，可能出现无关行跨屏滑动的误判。
- **移动预算 ρ = C_rebuild/C_move** 是成本阈值：**调低 → 预算紧、更多重建（保守）**；**调高 → 更多移动尝试**。题述「阈值低则保守、多重建」对应的是这个成本预算阈值。

典型判据示例（`r = k / max(n)`，默认 τ=0.6）：

- 列表内拖拽/排序：`r = 1.0` → move，`m` 通常为 1。
- 筛选微调，10 项留 8 项且顺序基本不变：`r = 0.8` → move。
- 两个 tab 各 10 项、仅 6 个 id 重合：`r = 0.6` 临界 → 身份闸过，再看 `m ≤ ρ`；顺序乱则成本闸可能兜到 rebuild。
- 切换到完全不同的数据集：`r = 0` → rebuild。
- 10 项只重合 3 项：`r = 0.3` → rebuild。

> 关键实现细节：LIS 的输入必须是**按稳定 id 对齐后的旧位置序列**（新顺序中每个共同 id 在旧数组里的下标），不是按下标对齐的全量序列。全新数据时共同 id 为空，`L = 0, m = 0`，根本没有「大量移动」；题述反例里的大量移动来自把未匹配项也纳入置换。重合率闸的价值是语义/动画策略切换与安全网，成本闸 `m ≤ ρ` 则是量化的「不如重建」兜底。

## API

```js
import {
  overlapStats,          // 重合率/Jaccard/仅旧/仅新
  lisIndices,            // O(n log n) LIS，返回原序列下标（稳定 tie-break）
  calibrateThreshold,    // 由实测成本比标定 τ
  decideMode,            // 双闸判定 -> { mode: 'move'|'rebuild', reason, ... }
  planReorder,           // 主入口 -> 完整计划
  executePlan,           // 用适配器执行 move 计划
} from './src/reorder.mjs';
import { computeFlips, frameTransform, flipKeyframes, FlipPlayer, playFlip } from './src/flip.mjs';
```

`planReorder(oldIds, newIds, { threshold = 0.6, rebuildCost, moveCost })` 返回：

```js
{
  mode: 'move' | 'rebuild',
  reason: 'same-batch-reorder' | 'overlap-below-threshold' | 'move-budget-exceeded',
  threshold, costs: { rebuildCost, moveCost, moveBudget },
  overlap: { overlapRate, jaccard, sharedCount, oldOnly, newOnly, ... },
  lis: { length, ids, seqIndices },
  keepIds,               // LIS 锚点：这些节点绝不重新插入
  moves: [{ id, fromIndex, toIndex, anchorBefore }],   // 恰好 m 条
  creates: [{ id, toIndex, anchorBefore }],
  removes: [{ id, fromIndex }],
  placements: [{ id, type: 'move'|'create', anchorBefore }], // 按新顺序
  moveCount, minMoveBound,
}
```

执行契约（真实 DOM 适配器）：`executePlan(plan, adapter)` 先 `adapter.remove(id)` 删消失项，再按 `placements` 顺序 `adapter.place(id, anchorBeforeId)`；`place` 负责取已有节点或建节点，并 `insertBefore(node, anchorNode)`（`anchorBeforeId === null` 时 append）。锚点都是 LIS 节点、全程不被移动，因此每个非锚点节点只插入一次，且最终顺序严格等于 `newIds`（测试里用 500 组随机新旧序列验证）。

## 移动路径下动画如何保持连续（FLIP 编排）

核心不变量：**稳定 key → 同一个 DOM 节点全程存活**；LIS 锚点连 `insertBefore` 都不调用。FLIP 只负责补偿「布局位置变了」的视觉差，不依赖节点重建。

一次提交的六个步骤（对应 `flip.mjs`）：

1. **First**：改动 DOM 前，对所有共同 id 批量 `getBoundingClientRect()` 存 `firstRects`（所有读集中在写之前，避免布局抖动）。拖拽提交时这一步在松手瞬间做，被拖行带着指针跟随的 transform，其 rect 就是松手时的视觉位置。
2. **Mutate**：`executePlan` 删/建/搬节点。被拖节点若有拖拽控制器写入的内联 transform，在此时清掉，把 transform 所有权交给 FLIP。
3. **Last**：DOM 变更后批量再读一次 `lastRects`（一次强制布局即可）。
4. **Invert**：`computeFlips` 算 `tx = first.x - last.x`、`ty = first.y - last.y`（尺寸变了再带 `sx/sy`）。首帧给节点 `translate(tx,ty) scale(sx,sy)`，它在视觉上恰好停在变更前的位置。
5. **Play**：下一帧把 transform 过渡到 `translate(0,0) scale(1,1)`，时长 200–300ms、`easeOutCubic`/`cubic-bezier(.22,.61,.36,1)`；只动 `transform`/`opacity`（合成器属性）。浏览器里推荐 `element.animate(flipKeyframes(flip), { duration, easing })`，WAAPI 自行处理起始帧与合成，避免手动强制回流；Node/测试环境用 `FlipPlayer` 注入时间戳逐帧驱动。
6. **收尾与降级**：`prefers-reduced-motion: reduce` 或 `duration=0` 时直接渲染终态（与 `animation` 模块 `respectReducedMotion` 语义一致）；新增行播 enter（opacity + 小位移）、删除行播 exit（淡出/折叠高度后 remove），时长与 FLIP 对齐。

连续性的三个关键细节：

- **交接无跳变**：FLIP 首帧位置 = 变更前视觉位置。拖拽中由指针驱动的被拖行，其 First rect 取松手时刻的视觉 rect，FLIP 从该点滑到槽位，拖拽跟手与落位动画是同一条运动曲线的延续；兄弟节点在拖拽过程中也可实时跑轻量 FLIP（每次 dragover 提交一次小计划），松手时做最终一次对齐。
- **中断可接续**：动画进行中又来了一次重排，先 `animation.cancel()`（或 `FlipPlayer.cancel()`），再记录 First —— 此时 `getBoundingClientRect()` 反映的是当前变换中的**视觉**位置，新 FLIP 从当前画面继续，不会跳回旧起点。
- **避免重建断动画**：只要走 move 模式，diff/渲染层就必须按 id 复用节点并执行 move 指令；绝不能在动画期间 `innerHTML = ...` 或按下标替换节点，否则 CSS/WAAPI 动画随节点销毁而中断。rebuild 模式下则主动放弃位置连续性，改用整表 enter/exit 或交叉淡入，这正是重合率闸存在的意义。

浏览器最小接线示例：

```js
import { planReorder } from './src/reorder.mjs';
import { computeFlips, flipKeyframes } from './src/flip.mjs';

const list = document.querySelector('#list');
const nodeById = new Map();
const rects = (ids) => Object.fromEntries(ids.map((id) => [id, nodeById.get(id).getBoundingClientRect()]));

function commit(oldIds, newIds, getItem) {
  const plan = planReorder(oldIds, newIds, { threshold: 0.6 });
  if (plan.mode === 'rebuild') {                 // 新数据：整体重建 + enter 动画
    list.replaceChildren();
    nodeById.clear();
    for (const id of newIds) list.append(createRow(getItem(id)));
    return;
  }
  const first = rects(plan.overlap.sharedIds);   // 1. First（写之前批量读）
  for (const r of plan.removes) { nodeById.get(r.id)?.remove(); nodeById.delete(r.id); }
  for (const p of plan.placements) {             // 2. Mutate（执行 LIS 计划）
    let node = nodeById.get(p.id);
    if (!node) { node = createRow(getItem(p.id)); nodeById.set(p.id, node); }
    list.insertBefore(node, p.anchorBefore ? nodeById.get(p.anchorBefore) : null);
  }
  const last = rects(plan.overlap.sharedIds);     // 3. Last
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduced) return;
  for (const flip of computeFlips(first, last).values()) {   // 4+5. Invert -> Play
    nodeById.get(flip.id).animate(flipKeyframes(flip), {
      duration: 260, easing: 'cubic-bezier(.22,.61,.36,1)',
    });
  }
}
```

## 自检

```bash
node --test reorder/test/   # 34 个用例：LIS 性质（300 组随机+暴力 DP 对拍）、
                            # 双闸阈值/成本边界、500 组随机序列执行器对拍、FLIP 帧值与降级
npm test                    # 全仓 232 个用例
```
