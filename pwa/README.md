# pwa

离线缓存验收：资源类型策略、版本化缓存与旧缓存清理、缓存范围覆盖率、
容量配额 × 比例与 LRU、用户隐私缓存登出清理、两种更新方式对照、确定性清单回放。

- `src/pwa.mjs`：策略分类（`pickStrategy` 等原有 5 函数保持不变）、
  `classifyResource/routeRequest/createCacheStore`、`planCacheScope/evaluateCoverage`、
  `retentionCutoffFromLastActive/planVersionSwitch`、
  `capacityCapBytes/lruEvictionPlan`、`planLogoutCleanup`、`rankUpdateStrategies`。
- `src/scenario.mjs`：固定资源清单（34 资源 / 10 页面 / 20 老客户端 / 5 标签页）、
  三个数字的公式校准、更新方式回放、事故复现、`buildDecisionReport` 确定性报告。
- `test/pwa.test.mjs`：题面既有 16 例（原样保留）。
- `test/pwa-scenario.test.mjs`：本题 31 例（三个数字、LRU、版本/隐私、更新对照、
  确定性双跑、路由器、bench 子进程）。
- `bench/cache-decision.mjs`：可复现报告 + 不变量断言。
- `DESIGN.md`：完整设计推导、数字容差带、取舍与需求映射。

## 运行

```bash
node --test                                                # 全仓自检（303 例）
node --test pwa/test/                                      # 本模块 47 例
node pwa/bench/cache-decision.mjs                          # 打印三个数字与对照表，断言全过 exit 0
```

三个结论（均由固定清单/统计导出，测试钉死，±20% 容差带见 DESIGN.md）：

1. **缓存范围 = 0.80**（离线可用 8/10 页面；核心路径 8/8 = 100%）。
2. **版本切换时机 = 7 天**（老版本客户端最后活跃时长 p90 = 168h；超线 dormant
   客户端旧缓存不必保留；v5 激活时删除全部 4 个旧版本缓存）。
3. **容量上限 = 128 MiB**（站点配额 256 MiB × 0.5；超限按 `(lastUsedAt, key)`
   LRU 淘汰，回放淘汰 19 张最旧预取图后回到上限内，核心条目全保留）。

更新方式对照：immediate 延迟 2s / 打断 2 次；wait-tabs 延迟 96h / 打断 0 次；
按 `(打断次数, 更新延迟)` 排序选 **wait-tabs** 为 SW 默认策略，配合主动更新提示
提供用户显式「立即刷新」。同一清单重放两次决策签名一致。
