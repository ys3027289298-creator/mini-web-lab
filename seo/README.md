# seo

`node --test` 跑自检。

## 基础能力

- `buildMeta` / `titleTooLong`：meta 拼装、标题像素宽度
- `canonicalOf` / `jsonLd`：URL 归一化、结构化数据

## 收录量下跌排查（空壳 + 重复内容）

事故背景：抓取频次未降（不是限流），但一批页面返回 200 且内容为空——
纯客户端渲染页面在爬虫脚本超时/预算耗尽时被抓成空壳，空壳累积被判低质量，拖累整站。

- `isEmptyShell`：剥掉脚本与标签后按可见文本判空壳，识别空挂载点（`#app` 空标签）
- `ssrCoverage`：服务端直出覆盖率 = 直出页面数 / 总页面数，低于阈值即仍有大量空壳
- `canonicalState` / `variantLink`：主版本判定；非主版本（分页/排序/筛选组合）链接带 nofollow
- `resolveCanonicalChain` / `checkCanonicalGraph`：canonical 必须单向指向确定版本；
  互相指向或成环时两个版本都不收录，函数会检出并报 `cycle`/`self`
- `indexDecision` / `decideAll`：确定性收录判定，同一批 URL 重放两次结果一致，且与输入顺序无关
- `renderStrategy`：SSR（改造大、一次到位、对动态内容友好）与预渲染（改造小、只对固定页面有效）的取舍
- `evaluatePlan` / `rankPlans`：全站 SSR 与仅需收录页 SSR 两方案，按空壳率、改造成本排序
- `observationWindow` / `auditSite`：一次算出三个数——SSR 直出覆盖率、重复内容占比、收录恢复观察周期（默认 4 周）
