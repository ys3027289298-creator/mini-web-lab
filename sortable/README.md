# sortable

拖拽排序的纯逻辑集合：目标索引修正、分页/跨页全局索引、版本号并发控制、提交载荷选型与确定性重放。纯函数、零依赖、Node ESM。

```bash
node --test sortable/test/sortable.test.mjs   # 本模块 67 条自检
npm test                                      # 全仓库 554 条自检
npm run verify:sortable                       # 重算三个结论并刷新 conclusions.json
```

`node sortable/verify.mjs` 会把题面要求的「三个数」当场从实现里算出来，断言全部不变量后写入
[`conclusions.json`](./conclusions.json)（规则类结论是精确整数推导，相对误差为 0，远严于两成）。

## 问题链路：三个「跨得越来越远」的坑

1. **当前页：移除与插入的索引错位。** 实现是「先 `splice(from,1)` 移除，再 `splice(to,0,moved)` 插入」。
   而 `to` 是**移除前原列表坐标系**里的目标下标；往下拖时目标锚点在源之后，移除会让它左移一位，
   不修正就会多插一格（刷新后顺序不对）。
2. **跨页：分页只改变展示，排序是全局的。** 只提交当前页的局部顺序，服务端无法把它放回全局位置，
   跨页拖动后整体顺序错乱。判据是「列表是否真的分页」（`pageSize < total`）；跨页要么禁用，
   要么按目标页把局部坐标换算成全局索引，在完整顺序上做同一次修正。
3. **并发：后提交覆盖先提交。** 两个人同时拖，各自界面都提示成功，但后一份整序提交静默覆盖前一份。
   每次提交必须带 `baseVersion`；服务端版本不一致时拒绝写入并返回 `conflict`，客户端提示刷新，
   而不是静默覆盖。

最后还有两条工程取舍与一个不变量：提交时机（每次移动都提交 vs 松手才提交）、
提交形态（整份顺序 vs 单笔「谁移到了谁前面」）；以及**同一串拖动重放两次必须得到同一最终顺序**。

## 结论一：索引修正规则（方向由拖拽上下定出）

坐标约定：下标 0-based；`to`/`anchor` 是移除前原列表中「要插到它之前」的锚点项下标；
`slot=k` 表示插到原第 `k` 项之前，`slot=n` 表示末尾。

```
方向 dir 由指针在 Y 轴的实际位移定出（pointerDeltaY > 0 为 down）；
没有指针信息（重放/脚本）时才退回 targetIndex 与 fromIndex 的大小关系。

insertAt = (dir === 'down') ? targetIndex - 1 : targetIndex
```

写成题面的式子就是「**目标索引大于源索引时减一**」，但减不减的权威是拖拽方向，
不是只比两个索引的大小——分页局部坐标、移除后坐标、占位符坐标下两个索引可能不在同一坐标系。

可复现样例（`verify.mjs` 结论一）：列表 `[a,b,c,d]`，把 `a`（from=0）拖到 `d`（target=3）之前，
方向 down：

| 做法 | 移除后数组 | 插入下标 | 最终顺序 |
| --- | --- | --- | --- |
| 不修正，直接用原目标下标 3 | `[b,c,d]` | 3（越到末尾） | `[b,c,d,a]`（多下移一位，错误） |
| 方向修正 `3-1=2` | `[b,c,d]` | 2 | `[b,c,a,d]`（`a` 正好在 `d` 前，正确） |

`targetIndex(items,0,3)` 现在返回 `{ index: 2, changed: true, direction: 'down' }`，
旧的 12 条断言一字未改全部通过。相邻项的同侧落点是合法的无变化（如 `[a,b,c,d]` 中把 `b`
拖到 `c` 之前，结果不变、`changed:false`），不会制造伪移动。

## 结论二：跨页按目标页重算全局索引

页码 1-based、页内局部下标 0-based：

```
globalIndex = (page - 1) * pageSize + localIndex
globalToPage(g): { page: floor(g/pageSize)+1, localIndex: g % pageSize }
```

跨页拖拽在**完整全局数组**上走结论一的修正（`moveAcrossPages`），返回完整新顺序作为提交物；
分页切片只是这份全局顺序的展示窗口。

可复现样例（`verify.mjs` 结论二）：12 项 `a…l`，每页 5 项
（第 1 页 `a–e` 全局 0–4，第 2 页 `f–j` 全局 5–9，第 3 页 `k,l` 全局 10–11）。
把 `a` 从第 1 页第 0 个拖到第 2 页第 2 项 `h` 之前：

| 量 | 值 |
| --- | --- |
| 源全局下标 `globalFrom` | `(1-1)*5+0 = 0`（`a`） |
| 目标锚点全局下标 `globalAnchor` | `(2-1)*5+2 = 7`（`h`） |
| 方向 / 修正后插入下标 | down / `7-1 = 6` |
| 全局最终顺序 | `b c d e f g a h i j k l` |
| 刷新后第 2 页切片 | `g a h i j`（`a` 落在 `g` 与 `h` 之间，正是落点） |

反证「只提交当前页」：第 1 页切片只含 5 个 id，全局有 12 个；若把 5 项的页序当整份顺序提交，
服务端整份替换会丢掉另外 7 项的位置（同一场景下页序载荷 63B、全局载荷 91B，
字节数背后是 **5/12 vs 12/12 的 id 覆盖**）。`createVersionedOrderStore.commitOrder`
还会校验提交顺序与当前顺序是同一批 id 的排列，长度/集合不符直接拒绝，防止页序误当整序写入。

策略开关 `crossPage`：

- `'recompute'`（默认）：真分页时按上表全局重算；
- `'disable'`：真分页时跨页拖拽直接返回 `{ ok:false, reason:'cross_page_disabled' }`，顺序不变；
- 列表未真正分页（`pageSize >= total` 或 `pageSize` 非正）时策略模式为 `'none'`，
  不存在跨页，页码坐标退化为全局坐标。

另一个方向同样验证：`j`（第 2 页末，全局 9）拖到第 1 页 `b`（全局 1）之前，
up 不修正，结果 `a j b c d e f g h i k l`，第 1 页为 `a j b c d`。

## 结论三：并发版本校验（乐观锁，不静默覆盖）

`createVersionedOrderStore(initialOrder)` 是纯内存的版本化顺序存储（模拟服务端）：
每次成功 `commitOrder` / `commitMove` 后 `version += 1`；提交体带 `baseVersion`，
只有 `baseVersion === currentVersion` 才写入，否则返回

```js
{ ok:false, conflict:true, reason:'version_mismatch',
  baseVersion, currentVersion, server:{ order, version }, signal:'refresh' }
```

且存储状态原样不变。`commitResultSignal(result)` 把结果翻译成 UI 信号：
冲突 → `{ status:'conflict', shouldRefresh:true, message:'顺序已被其他人更新，请刷新…' }`。

`verify.mjs` 里的双人时间线（与测试 `并发叙事：两人同时拖动…` 同一场景）：

| 时刻 | 用户 | baseVersion | 动作 | 结果 |
| --- | --- | --- | --- | --- |
| 1 | A | 0 | `a` 跨页拖到 `h` 前 | accepted → version **1**，顺序 `bcdefgahijkl` |
| 2 | B | 0 | `j` 跨页拖到 `b` 前（B 界面显示成功） | **conflict，currentVersion=1，写入未发生**，B 收到刷新信号 |
| 3 | B | 1 | 刷新拿到 A 的顺序，在最新顺序上重做 | accepted → version **2**，两人意图都保留 |

这就关掉了「后提交覆盖前一份、两边都提示成功」的事故：B 的旧版本提交在服务端被挡下，
必须刷新后以新版本重提。配套测试覆盖：旧版本冲突后状态不变、订阅者只在成功写入时被通知、
形状不符不升版本、`commitMove` 单笔路径用响应里的新版本续提（多笔序列不能一直用旧版本号）。

提交时机的取舍用精确请求数核算（`compareSubmitTiming`，每手势 12 个移动事件）：

| 时机 | 每手势请求数 | 实时性 | 冲突窗口/版本负担 |
| --- | --- | --- | --- |
| 松手才提交（on-release） | **1** | 否 | `baseVersion` 从加载/上次刷新持有到松手，窗口覆盖整个手势；每手势一次版本递增 |
| 每次移动事件都提交（every-event） | **12** | 是 | 请求密集、版本号连续 +1，客户端必须逐笔回写新版本，否则下一笔自冲突 |

只在本地排序、从不提交的反例由「存储 + 提交」这一层排除：排序结果必须经过
`commitOrder/commitMove` 落库并带版本，换设备刷新读到的是同一份全局顺序。

## 两种提交形态：请求体积 × 冲突处理，按两项排序选型

两个构造器都实算 UTF-8 字节（`utf8ByteLength`，用 `TextEncoder`），不是估的常量。
规范 workload：12 项、稳定 id 方案 `item_0001…item_0012`（固定宽度，可复现）、一串 3 次拖动：

| 策略 | 单请求体积 | 3 请求总体积 | 冲突画像（机制事实） | 冲突安全分 |
| --- | --- | --- | --- | --- |
| `full-order` 松手提交整份全局顺序 | **187 B** | 561 B | 每次 1 次版本校验；整份原子替换；无中间态；冲突粒度=整次手势，冲突即刷新重来 | 1.00 |
| `pairwise-move` 只提交 `{movedId, beforeId}` | **81 B** | 243 B | 每笔 1 次版本校验；多笔序列非单一事务、有中间顺序态、需要序号/幂等、失败要补偿或 rebase；冲突粒度=单笔 | 0.25（3 笔序列） |

体积随列表规模的实测曲线（单请求字节；pairwise 恒为 81 B，O(1)）：

| N | full-order | pairwise |
| --- | --- | --- |
| 12 | 187 B | 81 B |
| 50 | 643 B | 81 B |
| 200 | 2 443 B | 81 B |
| 1000 | 12 043 B | 81 B |

排序规则 `rankSubmitStrategies`：体积分 `1 - totalBytes/maxTotalBytes`（最省者得 1），
冲突分取 `conflictProfile` 按可数机制项扣出的分；默认权重 **体积 0.4 / 冲突 0.6**
（题面核心事故是静默覆盖，冲突安全优先），总分降序、平分时体积小者优先、再按名字稳定排序。

规范 workload 的排名：**full-order 0.60 > pairwise-move 0.38**，`chooseSubmitStrategy` 选
**`full-order`（松手提交整份全局顺序 + baseVersion）**。理由：

1. 跨页修正后手里本来就是完整全局顺序，整份提交与结论二的数据流天然一致，服务端一次原子写；
2. 一个版本号一次校验，正好实现结论三的「不一致就提示刷新」，没有多笔中间态；
3. 12 项时单请求 187 B，即便 N=200 也只有 2.4 KB，体积不构成问题。

pairwise 不是被否定，而是留给两种情形（函数都已实现并测试）：

- 规模很大、整份载荷超过预算：`chooseSubmitStrategy(cmp, { maxFullBytes: 1024 })`
  在 N=1000 时改选 `pairwise-move`（预算闸）；
- 纯体积权重（`volumeWeight:1, conflictWeight:0`）或单笔拖动（moveCount=1，
  pairwise 的冲突安全分也是 1.0）时排名反超。

两条路径在同一场景下必须收敛到同一顺序：测试用 `describeTargetMove(twelve, 0, 7)`
得到 `{movedId:'a', beforeId:'h'}`，`commitMove` 与 `commitOrder(planA.items)`
产出的顺序逐元素相等。

## 确定性重放：同一串拖动两次得到同一最终顺序

- `replayDragSequence(initial, moves)`：`moves` 与前端记录同形
  `{ from, to, direction?, placement?, pointerDeltaY? }`，逐笔作用在**演进中的列表**上；
  纯函数，不修改入参，不碰时间/随机/外部状态。
- `replayMoveLog(initial, ops)`：重放稳定 id 日志 `[{ movedId, beforeId }]`，
  不受中间下标变化影响，适合跨设备/跨会话。

验证（测试 + `verify.mjs` 双重）：

- 题面叙事序列重放两次，最终顺序与 trace 完全一致，初始数组不被修改，结果仍是同一批元素的排列；
- 固定种子 `mulberry32(20261206)` 的 **300 组**随机索引序列（每组 1–8 步、含 before/after），
  每组两次重放 deepEqual 且无元素丢失/重复；`verify.mjs` 另跑 200 组种子 `70065`；
- id 日志两次重放一致，且与逐笔调用 `moveBeforeById` 的结果相同；
- 同一串跨页拖动在两个独立版本化 store 上按版本号续提，终态都等于 `replayDragSequence` 的结果。

## API

```js
// 既有原语（行为不变）
targetIndex(items, from, to, { mode='insert', direction }) // -> { index, changed, direction? , reason? }
moveAcross(source, target, from, to)                       // 跨列移动
placeholder(items, index, size)                          // 拖动占位符
clampIndex(index, length)                                // 边界夹取

// 结论一：方向与修正
resolveDragDirection({ fromIndex, targetIndex, pointerDeltaY }) // 'up'|'down'|'none'
correctedInsertIndex(targetIndex, fromIndex, direction)        // 修正规则唯一实现
moveToSlot(list, from, slot, { direction })                    // 规范移除-插入 -> { ok, items, insertAt, direction, changed }
applyTargetMove(list, from, anchor, { placement='before', direction, pointerDeltaY })
moveBeforeById(items, movedId, beforeId, { idKey='id' })      // beforeId=null => 末尾
describeTargetMove(items, from, anchor, { placement, idKey }) // 索引拖拽 -> { movedId, beforeId }

// 结论二：分页与跨页
isActuallyPaginated(total, pageSize)
localToGlobalIndex(page, localIndex, pageSize) / globalToPage(globalIndex, pageSize)
paginate(items, page=1, pageSize=10)                        // -> { page, items, totalPages, hasPrev, hasNext, paginated, ... }
resolveCrossPagePolicy({ total, pageSize, crossPage })      // 'none'|'disabled'|'recompute'
moveAcrossPages(items, { pageSize, fromPage, fromLocal, toPage, toLocal, placement, crossPage, direction })

// 结论三：版本并发
checkVersion(baseVersion, currentVersion)
createVersionedOrderStore(initialOrder, { initialVersion=0, idKey='id' })
//   store.get() -> { order, version }
//   store.subscribe(fn) / store.commitOrder({ order, baseVersion }) / store.commitMove({ move, baseVersion })
commitResultSignal(result)                                 // -> { status:'saved'|'conflict'|'error', shouldRefresh, message }

// 结论四：载荷与选型
utf8ByteLength(text)
buildFullOrderPayload(order, { version, idKey })           // -> { kind, payload, json, bytes }
buildMovePayload(move, { version })
conflictProfile(kind, { moveCount })
compareSubmitStrategies({ size=12, idWidth=4, moveCount=3, sizes=[12,50,200,1000] })
rankSubmitStrategies(comparison, { volumeWeight=0.4, conflictWeight=0.6 })
chooseSubmitStrategy(comparison, { volumeWeight, conflictWeight, maxFullBytes })
compareSubmitTiming({ gestures=1, eventsPerGesture=10 })

// 结论五：重放与端到端
replayDragSequence(initial, moves)        // -> { ok, items, trace }
replayMoveLog(initial, ops, { idKey })    // -> { ok, items, trace }
createSortableList({ items, pageSize=10, crossPage='recompute', initialVersion=0, idKey })
//   -> { store, view(page), commitPageDrag({...}), commitCrossPageDrag({...}), signal }
```

## 边界与约定

- 所有函数不可变地返回新数组（store 内部状态除外），不修改调用方输入；src 内没有 `Math.random`、
  时间或网络依赖，随机只出现在测试/verify 的固定种子 PRNG 里。
- 非法索引/页码一律返回 `{ ok:false, reason }` 或抛带字段名的 `RangeError`（坐标换算函数），
  不会产生越界 `splice`。
- 版本号是单调递增整数；冲突是正常控制流而非异常，调用方按 `conflict`/`shouldRefresh` 处理。
- 本模块是纯逻辑层：DOM 拖拽事件、分页控件、HTTP 请求由接入方按上述契约接线；
  `createSortableList` 是把三层（分页视图 + 版本 store + 拖拽提交）串起来的可执行模型。
