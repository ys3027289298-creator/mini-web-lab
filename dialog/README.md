# dialog

弹层的堆叠、关闭、焦点与危险确认。一次误操作删掉四百多条订单，这篇文档把事故链上的每一环翻译成可自检的判据。

`node --test dialog/test/dialog.test.mjs` 跑这里的自检，`node --test` 跑全仓库。

## 事故链

删除确认框弹在「有未保存修改」提示之上。两个对话框按钮位置一样、文案相近，用户点的是删除确认，实际命中的是下面那层的「放弃」。关闭请求带着下层的标识打到服务端，服务端按标识执行删除 —— 四百多条记录没了。从备份恢复了大半，丢掉的三十多条要客户重新下单。

每一环都不是组件「看起来展示用」的问题，而是决策出错时的损失。五个修复点：

| 位置 | 原来的做法 | 现在的判据 | 拒绝的成本 |
| --- | --- | --- | --- |
| 打开 | 后开的盖前面，允许多个阻塞层 | 当前栈必须为空 | 用户先处理掉手上的对话框 |
| 关闭 | 按标识从栈里删，删到哪层算哪层 | 待关标识必须等于栈顶 | 多点一次关按钮 |
| 焦点 | 打开后焦点留在页面，回车命中默认按钮 | 打开即把焦点交给本层；关闭还给打开时记下的 opener | 无 |
| 服务端 | 收到标识就执行 | 请求标识与栈顶再比一次（一次字符串比较） | 一次重试 |
| 确定性 | 同一串操作重放结果可能不同 | 事件重放纯函数，两次轨迹逐字段相同 | 无 |

误点率另外由视觉区分压低：确认按钮用 danger 色、取消用中性色，文案说出动作与后果（「删除 437 条」对「保留」），默认动作和初始焦点都落在取消上。四项叠加后同层误点压到原来的十分之一（`METRICS.misclickFactor = 0.1`）。期望周损失 = 单次误删记录数 × 每周触发概率 —— 437 条、每周 0.04 次，是每周十几条（`expectedWeeklyLoss` 算出来 17.5）。

## 结论一：同一时刻只允许一个阻塞式弹层

`open(state, id, { blocking })` 的判据是 `state.length === 0`，不是「栈里有没有同名标识」。已有阻塞层时返回 `stack_not_empty` 并带上 `topId`，栈原样返回。

- 这条比「关闭时只关栈顶」更早地挡住事故：未保存提示还在时，删除确认根本没有机会打开，也就不存在「两个对话框按钮位置一样」的场景。
- 非阻塞浮层（toast 之类）传 `blocking: false`，不参与这条约束，也不抢焦点；栈里可以叠，但焦点仍归最上面的阻塞层。
- 拒绝没有副作用：被拒的那次打开不写栈，重放里后续点击的 `topId` 不变。

## 结论二：只允许关栈顶，判据是待关标识等于栈顶

`close(state, id)` 先取栈顶，`top.id !== id` 就返回 `not_top`，栈原样返回、原数组不被就地修改。相等才 `slice(0, -1)`。

- 「按标识删」之所以能把下层一起清掉，是因为删除是按 `findIndex` 命中的那一层做的；栈顶比对把删除范围限定在最后打开的那一层。
- 拒绝的成本是多一次点击；漏判的成本是整层记录。两边不对称，所以默认拒绝。
- 空栈返回 `empty`；关不存在的层同样是 `not_top`，没有「按标识找得到就删」的路径。

## 结论三：焦点跟着栈走，还给你打开时记下的引用

- 打开：`open` 返回本层的初始焦点（默认「对话框自身」），调用方拿到就聚焦，不能让焦点留在页面的默认按钮上 —— 事故里按回车命中的正是删除。
- 关闭且下面还有阻塞层：焦点回到那层（`restore_layer`），不回下层的触发点，否则用户会落在背景页面里。
- 关闭且栈空：焦点回到 `opener`（`restore_opener`）。`opener` 是打开时记下的引用，不是「最后点击的位置」—— 点遮罩关闭不会把焦点还给遮罩。
- `opener` 已从文档移除 / 禁用 / 隐藏 / `tabIndex < 0` 时返回 `opener_gone` 和 `null` 焦点，由调用方放弃聚焦。硬聚焦会让浏览器把焦点重置到页面开头。
- `focus(state, triggerId)` 是这条规则的只读投影，`masks` 同理：只有最上层的阻塞层显示遮罩。

## 结论四：危险确认的颜色、文案、默认动作

`confirmSpec({ destructive, count })` 产出的规格：确认按钮 `tone: 'danger'`、取消按钮 `tone: 'neutral'`，文案默认「删除 N 条」对「保留」，`defaultAction` 和 `initialFocus` 都是 `cancel`。

`auditConfirm(spec)` 把会让区分失效的写法列成问题：

| 问题 | 判据 |
| --- | --- |
| `same_tone` | 两个按钮颜色相同 |
| `missing_danger_tone` | 危险操作确认按钮不是 danger 色 |
| `cancel_danger_tone` | 取消按钮反而用了 danger 色 |
| `ambiguous_labels` | 文案相同、互相包含，或危险操作只写「确认 / 取消」这类代词 |
| `unsafe_default` | 危险操作的默认动作不是取消 |
| `focus_on_danger` | 初始焦点落在删除按钮 |

「按钮文案相近」这个设计假设在误点那一刻不成立：用户辨别的不是语义，是位置和颜色。措辞能一眼分开、颜色能一眼分开，成本很低，收益是把同层误点压到原来的十分之一。

## 结论五：服务端执行前再比一次栈顶

栈在前端内存里，删除请求打到服务端，标识没有和栈顶比对，于是错误落到了数据库上。

`authorizeAction({ topId, requestId, confirmed })` 的判据就一行字符串比较，拒绝时给出 `no_open_layer` / `missing_id` / `not_top` / `unconfirmed`。`executeDelete` 在这个判据后面执行：不一致时 `deleted: 0`、原记录原样返回，并在日志里留一条带 `requestId`、`topId`、`reason` 的拒绝记录；成功时同样留日志（`deleted` 为实际条数），恢复时按日志核对。

另外比一次动作：删除确认框点下去携带的动作必须是 `delete`，携带 `discard` 之类（下层的放弃按钮）时返回 `wrong_action` —— 这是事故里「点的是删除、执行的是放弃」在服务端留下的痕迹。

## 结论六：同一份点击重放两次给同样的删除动作

`replay(events)` 是纯函数，不藏模块状态。事件是 `open` / `close` / `click`，每一步在轨迹里记 `ok`、`reason`、`topId`、`focus`。

- 同一份事件跑两遍，`deepEqual(trace1, trace2)` 必须成立。做不到，说明确认框的标识没有跟着栈走。
- `click` 的 `layerId` 不在栈顶时 `executed: null`、`reason: 'not_top'`。重放把事故里的那次点击再做一遍，结果是零删除而不是四百多条。
- 打开被拒（`stack_not_empty`）的那一步不改变后续栈顶，重放继续。

## 取舍与量化的口径

- 判据的成本是一次整数比较和一次字符串比较；收益是整层记录。两次比较都不依赖网络、不依赖渲染时序，因此可以放在最前面，也可以放在服务端。
- 颜色区分是设计成本，不是实现成本；它不改变点击链路，只降低误点概率。`misclickFactor` 记的是「原来的十分之一」这个量级，不精确到具体场景。
- 期望周损失是「单次误删记录数 × 每周触发概率」，两项都按实际值传入，不做四舍五入以外的处理（`expectedWeeklyLoss` 保留一位小数）。
- `METRICS.tolerance = 0.2` 沿用仓库里其他模块的容差口径，只用于比较类结论，不参与上面的判据。

## API

```js
import {
  open, close, focus, masks,
  confirmSpec, auditConfirm,
  authorizeAction, executeDelete,
  replay, expectedWeeklyLoss,
  canReceiveFocus, METRICS,
} from './dialog/src/dialog.mjs';
```

| 函数 | 输入 | 输出（关键字段） |
| --- | --- | --- |
| `open` | `(state, id, { opener, focus, blocking, action })` | `{ ok, reason, stack, topId, focus }` |
| `close` | `(state, id)` | `{ ok, reason, stack, topId, focus }` |
| `focus` | `(state, triggerId)` | `{ at, layer }` |
| `masks` | `(state)` | `[{ id, mask }]` |
| `confirmSpec` | `({ destructive, count, … })` | `{ destructive, confirm, cancel, defaultAction, initialFocus }` |
| `auditConfirm` | `(spec)` | `string[]` |
| `authorizeAction` | `({ topId, requestId, confirmed })` | `{ ok, reason }` |
| `executeDelete` | `({ topId, requestId, confirmed, rows, action, log })` | `{ ok, reason, deleted, rows, log, entry }` |
| `replay` | `(events)` | `trace[]` |
| `expectedWeeklyLoss` | `({ recordsPerMisdelete, probabilityPerWeek })` | `number` |
