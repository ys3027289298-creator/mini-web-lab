# seal —— 电子合同盖章

电子合同盖章域的纯逻辑模块：模板关键区推荐位、相交警告、骑缝章按页切分与边距协商、
印章图片打印合成、文档哈希与盖章后不可变、按页并发锁。

```bash
node --test seal/   # 只跑 seal 的三个测试文件
npm test            # 跑全仓库 623 个自检
```

无外部依赖（文档哈希用 Node 内置 `node:crypto` 的 SHA-256）。所有定位/切分/模拟函数都是
纯函数：同一输入两次结果 `deepEqual`，同一份合同盖两次得到同样的页码偏移。

## 事故与对应实现

| 问题（来自退回案例） | 实现 | 关键导出 |
| --- | --- | --- |
| 拖动定位、三种模板关键区位置不同，习惯拖右下角在模板二压住金额 | 模板关键区坐标 + 并集外网格/邻接锚点搜索推荐位 | `TEMPLATES`、`recommendPosition`、`keyRegionList`、`forbiddenUnion` |
| 拖进关键区要有警告，触发条件=印章矩形与任一关键区相交 | 严格 AABB 正面积相交判定，告警不阻止放置 | `checkSealWarning`、`handleDragDrop` |
| 只警告不推荐时用户仍随手拖回 | 路线对照模拟，量化「推荐 vs 只警告 vs 强制固定」 | `simulateStrategy`、`compareSealStrategies` |
| 骑缝整章画在第一页右缘，第二页空白 | 按竖直中线切两半，分放两页边缘，`y` 严格一致；支持 spread/stacked 两种模型 | `splitCrossPageSeal`、`sliceSealImage`、`computeBindingY` |
| 纵向偏移由装订线定，装订线取决于打印边距；客户端/打印端边距不同 | 边距协商：先用打印端最小边距，放不下再按可用盒缩章 | `negotiatePrintMargins`、`fitScale` |
| PNG 透明通道被打印端当白色，深底上出白框 | 白转透明抠图 / 按背景 alpha 合成 / 抽专色版三条路 | `whiteToTransparent`、`flattenOverBackground`、`extractSpotPlate`、`prepareSealForPrint` |
| 盖章后调页序导致文档哈希变化、验签失败 | 覆盖页序+逐页内容的 SHA-256 记录；盖章后改动被守卫拒绝；按页面内容哈希只重盖受影响页 | `createSealRecord`、`verifyDocument`、`guardPostSealMutation`、`planReseal`、`executeReseal` |
| 两个审批人并发盖章，读-改-写丢章 | 页级锁 + 锁内完成读改写；锁粒度=页，TTL=一次盖章耗时+宽限 | `createPageLockManager`、`lockHoldForSeal`、`createPageSealStore` |

原有 API `place / acrossPages / overlap / layer` 行为与测试契约保持不变
（见 `test/seal.test.mjs`）。

## 三种模板的关键区坐标（页面 600×800，原点左上，y 向下）

| 模板 | 金额 amount | 签章栏 signature | 日期 date | 习惯右下角 `{460,660,100×100}` 的碰撞 |
| --- | --- | --- | --- | --- |
| `top_table` 顶部表格型（模板一） | `{350,80,210×64}` | `{60,668,250×96}` | `{360,700,180×44}` | 压日期 |
| `bottom_right_amount` 右下金额型（模板二，事故模板） | `{372,648,188×60}` | `{56,660,260×100}` | `{372,724,188×40}` | **压金额 + 日期** |
| `middle_table` 中部表格型（模板三） | `{120,300,360×70}` | `{60,670,240×90}` | `{380,700,180×44}` | 压日期 |

关键区域三类齐全；可盖区 = 页面安全框（默认 margin 24）− 三者并集。

## 推荐位算法（`recommendPosition`）

1. 候选集 = 安全框内步长 8 的网格点 ∪ 每个关键区四边的邻接锚点（外侧留 `clearance=4`）
   ∪ 四角/四边中点。邻接锚点保证推荐位紧贴签章栏等语义位置，而不是随机角落。
2. 过滤：候选矩形（外加 clearance 膨胀）与任一关键区正面积相交即淘汰；
   边贴边（零面积）按不相交处理。
3. 打分（越低越优，权重可配）：
   `score = 1·到签章栏间距 + 0.12·(到页底距离/页高)·100 + 0.04·(到页右距离/页宽)·100`。
   以「靠近签章栏」为主，带一点靠下、靠右的习惯偏好。
4. 排序键 `score → y → x` 全确定，无随机/时钟；返回首选与 `alternatives`。

默认 100×100 章在三模板上的推荐位（测试锁定其零相交与贴近签章栏）：

- 模板一：`{x:210, y:564}`（签章栏右上方）
- 模板二：`{x:216, y:556}`（签章栏右上方，避开右下金额格）
- 模板三：`{x:304, y:592}`（签章栏右侧、日期上方的空隙）

用户拖放仍走 `handleDragDrop`：先 `place` 夹回页面，再 `checkSealWarning`
（相交即 `warning:true` 并带 `hits[].kind/overlapArea`），同时回传推荐位；
警告是提示不是阻断，用户可以坚持放在关键区。

## 路线取舍：按模板推荐 vs 强制固定位置

用同一套确定性模拟（`compareSealStrategies`，种子 `20261207`，每模板 48 个
「右下角习惯 + 抖动 ±46」落点，共 144 个样本；推荐采纳率 0.82、告警后修正率 0.25；
结果可重放）各算一次两个指标：

| 路线 | 用户灵活度 | 最终出错率（章压关键区） | 碰撞样本 | 综合分（灵活 0.4 + 安全 0.6） |
| --- | --- | --- | --- | --- |
| 只警告不推荐（反例） | 1.00（仍可任意拖） | **0.722**（104/144） | 警告 140，仅 36 个被修正 | 0.567 |
| **按模板推荐 + 可拖 + 警告（选定）** | **1.00**（推荐只是默认位，随时可拖） | **0.125**（18/144） | 采纳推荐 114；残留 18 | **0.925** |
| 强制固定右下角（对照） | **0.00**（坐标写死） | **1.00**（144/144，三模板全撞） | 单一坐标无法适配三种布局 | 0 |

结论：`template_recommend` 在两个指标上**同时占优**（`recommendationDominatesFixed=true`），
相对「只警告」把碰撞/退回代理率降低 **82.7%**（≥「降了大半」的叙事），且选中路线自身
出错率 0.125 落在两成预算内。强制固定位灵活度为 0，且右下角固定位在三种模板上全部压区；
即使另选一个三模板共有的安全点（如左上 `{60,180}`），也远离签章栏、语义不佳且剥夺用户调整权。
只做警告不做推荐的反例被量化验证：警告后多数落点仍停在碰撞区。

## 骑缝章切分与边距协商

`splitCrossPageSeal({ seal:{width,height}, page, margin?, clientMargin?, printer?, binding?, layout? })`：

- `negotiatePrintMargins`：候选边距按升序尝试，**先用打印端 `printer.minMargin`（默认 10）**
  使可印版面最大；客户端边距仅记录，低于打印硬下限时标记 `clientBelowPrinterMin` 并以打印端为准。
- 最小边距下按 scale=1 做放置可行性检查（半宽 `w/2` 与章高都要进 `[m, page−m]` 盒）；
  放不下则 `scale = min(1, 可用高/章高, 2·可用半宽/章宽)`，即「不够再缩」，返回 `shrunk` 与步骤。
- 纵向偏移 `computeBindingY`：装订线锚点默认页中（`position:'center'`，也支持 `top/bottom/比例/y`），
  章中心对齐锚点后夹进协商边距的纵向可印盒——边距变，偏移随之确定。
- 切分（spread 默认）：整章竖直中线切源图两半；左半（source `x:[0,w/2)`）画到
  第 1 页右缘 `rect.x = page.w − m − halfW`；右半（source `x:[w/2,w)`）画到第 2 页左缘
  `rect.x = m`。两个 `part.rect.y` 严格相等，输出 `pageOffsets = {1:y,2:y}` 与
  `registration.identical`。`layout:'stacked'` 为物理叠页模型，两半都贴各自页右缘。
- `sliceSealImage(image,{cuts:2})` 直接对 RGBA 像素图切片，供渲染端按页取图。
- 确定性：输出含 `determinismKey`，同输入两次 `deepEqual`（测试覆盖）。

## 印章图片的白框修复

像素图统一为 `{ width, height, data: Uint8ClampedArray(RGBA) }`：

- `whiteToTransparent`（规则「白色变透明，深色保留」）：亮度 `L≥240` → alpha 0；
  `L≤150` → 覆盖率 1（印章红亮度约 96，原样保留）；中间线性过渡保证抗锯齿边缘平滑；不改输入。
- `flattenOverBackground(fore, background)`：标准 src-over 合成到给定背景色/背景图，
  透明与抠白区域落为深色背景——这是「按背景色合成」路线，白框消失（测试断言原白像素等于背景色、
  全图无近白像素）。
- `extractSpotPlate`：把抠图后的 alpha 作为墨量覆盖率生成单通道专色版
  `{ mode:'spot-color', spot:{name:'SEAL_RED', rgb:[192,57,43]}, coverage }`，
  打印走专色 plate，不再把透明通道 flatten 成白色。
- `prepareSealForPrint(img,{strategy})` 分派 `spot | composite | keyout | auto`。

## 盖章后不可变与重盖

- `canonicalJSON`（键排序、数组保序）+ `sha256Hex`（Node crypto，与验签端标准向量一致）。
- `pageContentHash(page)` 只哈希 `{id, content}`（或剔除 seals 等运行时字段）；
  `documentHash(doc) = SHA256(canonical({v:1, order: 页id序列, pages: 逐页内容哈希}))`，
  所以**调页序、改内容、增删页都会改变文档哈希**——正是事故中验签失败的根因。
- `createSealRecord(doc)` 固化 `{ sealedHash, pageHashes, order }`；`verifyDocument(doc, record)`
  重算比对并返回 `changedPages / orderChanged`。
- `guardPostSealMutation`：盖章记录与当前文档不一致时返回 `sealed_document_immutable`，
  产品上禁止直接改结构；变更必须走重盖。
- `planReseal(doc, record)` 以逐页内容哈希为依据：`content_changed`（哈希不同）、
  `position_changed`（页序中位置变化）、`page_added` 进 `affectedIds`；`page_removed` 单独上报
  且仍触发 `needReseal`。`executeReseal(doc, record, resealPage)` 只对受影响页调用重盖
  （回调函数或 `{pageId: spec}` 映射），未受影响页保留原章，随后生成新记录并自验通过。

## 并发盖章

- `createPageLockManager()`：`acquire(pageId,{owner,ttlMs})` / `release(pageId,token)` /
  `renew` / `isLocked` / `waitAcquire` / `withLock`；同页互斥、不同页并行；
  TTL 用可注入时钟，过期自动回收。
- `lockHoldForSeal(durationMs,{graceMs:50}) = durationMs + graceMs`：锁持有时间由一次盖章耗时定出
  （锁在临界区结束时 finally 释放，TTL 只是崩溃兜底）。
- `createPageSealStore()`：`sealPage` 在页锁内 `await sleep(durationMs)` 模拟盖章耗时后
  读-改-写页章列表。并发测试中两个审批人同盖一页，两枚章按获取顺序都保留（修复丢失更新）；
  不同页并发互不阻塞。

## 验收口径（`sealQualityReport()` 一键跑固定夹具）

三个盯住的指标误差都不超过两成（`SEAL_METRICS.tolerance = 0.2`），实测固定夹具上均为 0：

| 指标 | 度量 | 预算 | 实测 |
| --- | --- | --- | --- |
| 推荐位算法 | 推荐矩形与关键区并集的相交面积 / 章面积（三模板最大） | ≤ 0.2 | **0**，且双算一致 |
| 骑缝切分 | 两半纵向错位/章高、半宽误差（三模板最大） | ≤ 0.2 | **0**，双盖页码偏移一致 |
| 盖章后不可变 | 四类篡改（改内容/调序/删页/加页）漏检率 | ≤ 0.2 | **0**（4/4 检出并给出重盖规划） |

`sealQualityReport().allPass === true`，对应断言在 `test/seal-system.test.mjs` 末尾。

## 文件

- `src/seal.mjs` —— 全部实现（保留原有四个导出，新增导出均带语义化别名）。
- `test/seal.test.mjs` —— 原有 11 个契约测试，未改动。
- `test/seal-position.test.mjs` —— 模板/推荐/警告/路线模拟/图片（31 个）。
- `test/seal-system.test.mjs` —— 边距协商/骑缝/哈希/重盖/锁/质量报告（29 个）。
