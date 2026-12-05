# empty

`node --test` 跑自检。

空状态：按「总量是否为零」做原因分类、五类文案与引导动作、删掉最后一条的
操作上下文、独立埋点的两个维度与流失率，以及轻量/重量两种呈现的选型。

## 1. 判定判据：看「总量是否为零」，不看「当前列表是否为空」

旧空状态只有一个分支，新用户一个筛选都没设，也看到
「没有找到内容，试试调整筛选条件」——同一句话掩盖了三种完全不同的空因，
而三类的下一步动作各不相同：真没数据要去创建、筛选后没有要清筛选、
加载出错要重试。

判据写成式子（`decideReason` / `classify`）：

- `totalAll === 0` → **真空** `no_data`（首次访问 `firstVisit` 时为 `first`，
  文案换成「创建第一个」），主动作 `create`；
- `totalAll > 0` 且当前列表为空 → **筛选所致** `filtered`，主动作 `clear`；
- `ctx.error` → `error`，优先级最高，主动作 `retry`；
- 当前列表有数据 → `not_empty`，空状态根本不该渲染。

注意分界用的是总量字段（兼容 `total` / `totalCount`），不是当前列表长度；
`isListEmpty` 只用来确认「现在确实处于空态」这个前提。`canClear(ctx)` 同样
守这条线：`hasFilter && totalAll > 0` 才允许清筛选，总量为零清了也没有。

判定是纯函数，不含时间与随机：`classify(ctx)` 返回视图模型
`{ reason, totalAll, listEmpty, hasFilter, title, description, action }`，
`replayReasons` / `replayClassify` 支持把同一批快照重放两次做对账，
结果逐字段深相等（有专门测试）。

## 2. 五类空状态，五套文案：类型超过三类就拆

取舍是：一套文案省事但会误导，多套文案准确但要维护。按空状态类型数定——
**超过三类就拆**（`shouldSplitCopy(kindCount)`，阈值 3，即 `> 3`）。
本模块有 5 个可渲染类型，`EMPTY_COPY` 每类一套标题 + 说明 + 按钮：

| reason | 触发条件 | 标题 | 主动作（埋点 action） |
| --- | --- | --- | --- |
| `error` | `ctx.error` 真值 | 内容加载失败 | `retry` 重试 |
| `all_done` | 删除最后一条的操作上下文 + 列表空 | 已经全部处理完了 | `done` 完成（次级 `create` 新建一条） |
| `filtered` | `totalAll > 0` 且列表空 | 没有符合筛选条件的内容 | `clear` 清除筛选 |
| `first` | `totalAll === 0` 且 `firstVisit` | 还没有内容，从第一条开始 | `create` 创建第一个 |
| `no_data` | `totalAll === 0` | 还没有任何内容 | `create` 去创建 |

`validateCopyTable()` 自检每套文案完整、动作在 `EMPTY_ACTIONS` 枚举内；
按钮文案还要过既有 `fits` 两行长度约束。旧通用句 `LEGACY_GENERIC_COPY`
只留作回归对照，任何分支不得再使用。

反例：如果所有空状态都提示「去创建」，在筛选结果场景会把用户引到错误方向——
他创建了内容，筛选结果依然是空的。测试锁死 `filtered` 的主动作只能是 `clear`。

## 3. 操作上下文：同一个空列表，不同操作含义不同

用户删掉最后一条后，空列表和「本来就没有数据」在快照上可能一模一样
（`totalAll === 0`、`items === []`），但含义不同：前者是任务收尾，应提示
「已经全部处理完了」，后者是起点，应引导创建。这一类只能靠**操作上下文**
识别，`isDeleteLastContext` 兼容三种写法：

- `lastAction` / `afterAction` / `operation` 为 `'delete-last'`
  （及 `delete_last` / `deleted-last` / `last-deleted`）；
- 动作为 `'delete'` 且带 `deletedLast` / `wasLast` / `lastDeleted` / `isLast`；
- 布尔标记 `deletedLast` / `wasLast` / `lastDeleted`。

判定优先级为：错误 > 列表非空 > 删除收尾上下文 > 总量为零 > 总量非零列表空。
收尾态的主按钮是「完成」(`done`) 而不是「去创建」；仍想录入的用户走次级
「新建一条」。

## 4. 埋点：空状态单独打点，两个维度算流失率

空状态此前没有埋点，没人知道多少用户卡在空页面。现在固定两个事件
（`EMPTY_TRACK_EVENT`）：

- `empty_state_view`：空状态曝光，载荷 `{ event, reason, suggestedAction }`
  ——维度一是**空的原因**（五类之一），并带上当时给出的推荐动作；
- `empty_state_action`：用户点击下一步，载荷 `{ event, reason, action }`
  ——`reason` 复用曝光判定，`action` 是**用户接下来的动作**
  （`retry` / `clear` / `create` / `done`，或 `dismiss` / `leave` / `close`
  表示直接离开）。

载荷构造器 `buildEmptyViewEvent` / `buildEmptyActionEvent` 是纯数据、
不盖时间戳（时间由上报层发送时盖），重放一致。`createEmptyTracker(emit)`
是带留存的上报器：`view(ctx)` 记曝光、`act(reason, action)` 记动作、
`click(state)` 从视图模型取主/次按钮动作；`emit` 抛错不影响主流程。

有了 `reason × action` 两维，`churnByReason(events)` 按原因汇总
`views / actions / conversion / churnRate = 1 - actions/views` 并按流失率
降序；`guidancePriority(events, { threshold = 0.5 })` 直接给出
「流失率 ≥ 50%、最该先优化引导」的空状态类型——优化投入由这个比例决定，
而不是凭感觉。

## 5. 呈现选型：一句文案加一个按钮，还是插图加引导步骤

两种呈现对照评估，各算一次开发成本与转化率（`PRESENTATION_OPTIONS`，
数字为规划估值，接入真实埋点后替换）：

| 呈现 | 开发成本（人天，越低越好） | 转化率（越高越好） | 归一化得分（等权） |
| --- | --- | --- | --- |
| `compact` 一句文案 + 一个按钮 | 1 | 0.42 | 0.818 |
| `guided` 一段插图 + 引导步骤 | 3 | 0.66 | 0.667 |

`rankPresentations` 把成本按 `minCost / devCost`、转化按
`conversion / maxConversion` 归一化后加权排序（量纲不同不能直接相加）；
`robustPresentationWinner` 在权重 ±20% 带内取 0.4 / 0.5 / 0.6 三个点
扰动，赢家不变才算结论可靠。当前估值下三个点 `compact` 都第一
（最近的一点 0.782 vs 0.733），`chooseEmptyPresentation()` 选定 `compact`：
本模块有五套文案要维护、按钮文案受两行限制、纯逻辑库没有插图资产；
`guided` 留作 `guidancePriority` 筛出的高流失类型的二期实验，
用真实转化率重跑选型即可。选型函数是数据驱动的——测试里用一组
「低成本低转化 vs 高成本高转化」的数字验证过 `guided` 可以反超。

## 三个数

1. **分类判据的分界只有一个零**：`totalAll === 0` 即真空（`create`），
   `totalAll > 0` 且列表空即筛选所致（`clear`）；判定为纯函数，
   同一快照重放两次 `deepEqual`，总量在 ±20% 缩放（10→8/12）下结论不变。
2. **埋点维度固定两个**：`reason`（`error` / `all_done` / `filtered` /
   `first` / `no_data` 五类）与 `action`（用户下一步动作）；
   事件名 `empty_state_view` / `empty_state_action`，
   流失率口径 `churnRate = 1 - actions / views`。
3. **引导动作一一对应**：`error→retry`、`filtered→clear`、
   `first/no_data→create`、`all_done→done`（次级 `create`）；
   呈现选型在成本/转化权重 ±20% 扰动下稳定选 `compact`，
   换用实测数据后结论可由同一函数重算。
