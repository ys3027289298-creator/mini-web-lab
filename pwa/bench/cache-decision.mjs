#!/usr/bin/env node
// PWA 离线缓存决策：三个数字校准 + 策略/版本/容量/隐私/更新对照 + 双跑确定性。
// 无第三方依赖，Node 18+：
//   node pwa/bench/cache-decision.mjs
// 退出码非 0 表示不变量被破坏（可接 CI）。

import assert from 'node:assert/strict';
import {
  SCENARIO_MANIFEST,
  SCENARIO_PREFIX,
  SCENARIO_VERSION,
  SCENARIO_OWNER,
  ORIGIN_QUOTA_BYTES,
  CAPACITY_RATIO,
  CAPACITY_CAP_BYTES,
  RETENTION_CUTOFF_MS,
  EXISTING_CACHE_NAMES,
  buildDecisionReport,
  runsAreDeterministic,
  buildLruEntries,
} from '../src/scenario.mjs';
import { lruEvictionPlan, planCacheScope } from '../src/pwa.mjs';

const line = (s = '') => console.log(s);
const MiB = 1024 * 1024;
const HOUR_MS = 3600 * 1000;
const DAY = 24 * HOUR_MS;

line('============================================================');
line(' PWA 离线验收：缓存范围 / 版本切换时机 / 容量上限 + 更新方式对照');
line('============================================================');
line(`资源清单：${SCENARIO_MANIFEST.resources.length} 个资源，${SCENARIO_MANIFEST.pages.length} 个页面`
  + `（核心 ${SCENARIO_MANIFEST.pages.filter((p) => p.core).length} 个）`);
line(`缓存前缀/版本：${SCENARIO_PREFIX}-v${SCENARIO_VERSION}；隐私用户：${SCENARIO_OWNER}`);
line('');

const r = buildDecisionReport();

// ---- 三个交付数字 ----
line('【三个交付数字】');
line(`  1) 缓存范围 coverageRatio        = ${r.numbers.coverageRatio}`
  + `（离线可用 ${r.numbers.readyPages}/${r.numbers.totalPages} 页面；`
  + `核心路径 ${r.numbers.coreReady}/${r.numbers.coreTotal} = ${r.numbers.coreCoverageRatio}）`);
line(`     公式：离线可用页面数 ÷ 总页面数；±20% 容差带 [${(0.8 * r.numbers.coverageRatio).toFixed(2)}, ${(1.2 * r.numbers.coverageRatio).toFixed(2)}]`);
line(`  2) 版本切换时机 retentionCutoffMs = ${RETENTION_CUTOFF_MS}（p90 老客户端最后活跃 = ${RETENTION_CUTOFF_MS / DAY} 天）`
  + `；超线 dormant 客户端 ${r.numbers.dormantOldClients} 个`);
line(`     公式：p90(老版本客户端距最后活跃时长样本, n=20)；±20% 容差带 [${Math.round(RETENTION_CUTOFF_MS * 0.8 / DAY)}d, ${Math.round(RETENTION_CUTOFF_MS * 1.2 / DAY)}d]`);
line(`  3) 容量上限 capacityCapBytes       = ${CAPACITY_CAP_BYTES}（配额 ${ORIGIN_QUOTA_BYTES / MiB} MiB × 比例 ${CAPACITY_RATIO} = ${CAPACITY_CAP_BYTES / MiB} MiB）`);
line(`     公式：浏览器单站点配额 × 取用比例；±20% 容差带 [${Math.round(CAPACITY_CAP_BYTES * 0.8 / MiB)}MiB, ${Math.round(CAPACITY_CAP_BYTES * 1.2 / MiB)}MiB]`);
line('');

// ---- 缓存范围明细 ----
line('【缓存范围：每页离线判定】');
for (const row of r.coverage.rows) {
  line(`  ${row.core ? '核心' : '非核'} ${row.pageId.padEnd(16)} ready=${row.ready ? 'true ' : 'false'} missing=[${row.missing.join(', ')}]`);
}
line(`  范围规划：缓存 ${r.scope.cachedIds.length} 个核心依赖资源（公共 ${r.scope.publicCachedIds.length} / 用户隔离 ${r.scope.userCachedIds.length}），`
  + `合计 ${r.scope.cachedBytes} B`);
line(`  登出清除用户缓存后：覆盖率 ${r.coverage.afterLogoutRatio}（${r.coverage.afterLogoutReadyPages}/10），核心覆盖率 ${r.coverage.afterLogoutCoreRatio}`);
line('');

// ---- 策略分类 ----
line('【按资源类型的缓存策略】');
const strategyCount = {};
for (const d of r.scope.decisions) {
  const k = `${d.kind}/${d.strategy}/${d.store}`;
  strategyCount[k] = (strategyCount[k] || 0) + 1;
}
for (const [k, n] of Object.entries(strategyCount).sort()) line(`  ${k.padEnd(38)} × ${n}`);
line('  静态资源 cache-first；接口数据 network-first 并回退缓存；页面导航 network-first 回退外壳/兜底页；POST/no-store 不入库。');
line('');

// ---- 版本与隐私 ----
line('【版本切换：v5 激活时的缓存操作】');
line(`  caches.keys() 快照：${EXISTING_CACHE_NAMES.join(', ')}`);
line(`  删除全部旧版本缓存（${r.versionSwitch.deleteCount}）：`);
for (const n of r.versionSwitch.deleteCaches) line(`    - DELETE ${n}`);
line(`  保留：${r.meta.prefix}-v${r.meta.version}（当前主缓存）与 ${r.meta.prefix}-v${r.meta.version}-user-${r.meta.ownerId}（当前用户池，登出时清）`);
line(`  长期不活跃老客户端（lastActiveAgo > ${RETENTION_CUTOFF_MS / DAY}d）：${r.versionSwitch.dormantClients.map((c) => c.clientId).join(', ') || '无'}`);
line(`  登出清理（owner=${r.logout.ownerId}）：${r.logout.deleteCaches.join(', ') || '无'}`);
line('');

// ---- 容量 LRU ----
line('【容量超限 LRU 回放（核心条目 + 80 张 2MiB 无界预取图）】');
line(`  淘汰前总字节 ${r.capacity.initialBytes}（上限 ${r.capacity.capBytes}）→ 淘汰 ${r.capacity.evictKeys.length} 条 / ${r.capacity.evictedBytes} B`);
line(`  淘汰顺序（最久未用 → 先淘汰）：${r.capacity.evictKeys.join(', ')}`);
line(`  淘汰后总字节 ${r.capacity.finalBytes}（≤ 上限 ${r.capacity.capBytes}）`);
line('');

// ---- 更新方式对照 ----
line('【两种更新方式对照（同一标签页轨迹回放一次）】');
for (const run of r.update.runs) {
  line(`  ─ ${run.mode}`);
  line(`    更新延迟 activationDelayMs = ${run.activationDelayMs}（${(run.activationDelayMs / HOUR_MS).toFixed(2)} h）`);
  line(`    打断次数 interruptions     = ${run.interruptions}${run.interruptedTabs.length ? `（${run.interruptedTabs.map((t) => `${t.tabId}:${t.taskKind}`).join('、')}）` : ''}`);
  line(`    加权代价 costMs(24h/次)   = ${run.costMs}`);
}
line(`  按 (打断次数 asc, 更新延迟 asc) 排序：${r.update.rankedModes.join(' > ')}  => 选用 ${r.update.chosenMode}`);
line(`  加权代价敏感性排序（新鲜度优先口径）：${r.update.rankedByCostModes.join(' > ')}`);
line('  落地：SW 默认 wait-tabs 温和激活（零打断）+ 主动更新提示提供「立即刷新」（用户显式触发 immediate）。');
line('');

// ---- 事故复现 ----
line('【验收事故复现：商品详情 /products/p-1001 断网访问】');
line(`  修复前（仅外壳+静态）：renderable=${r.incident.beforeFix.renderable}，缺数据=[${r.incident.beforeFix.missingData.join(', ')}] → 白屏`);
line(`  修复后（范围含接口缓存）：renderable=${r.incident.afterScope.renderable}，缺失=[${[...r.incident.afterScope.missingData, ...r.incident.afterScope.missingAssets].join(', ') || '无'}]`);
line(`  登出后（公共缓存仍在）：renderable=${r.incident.afterLogout.renderable}`);
line('');

// ---- 确定性双跑 ----
const det = runsAreDeterministic();
line('【确定性：同一资源清单重放两次】');
line(`  报告深相等 identical=${det.identical}；决策签名一致 signatureEqual=${det.signatureEqual}`);
line(`  决策签名：${det.signature.slice(0, 160)}…`);
line('');

// ---------------------------------------------------------------------------
// 不变量断言（破坏即退出码 1）
// ---------------------------------------------------------------------------
assert.equal(r.numbers.coverageRatio, 0.8, '缓存范围必须是公式在清单上的输出 8/10');
assert.equal(r.numbers.coreCoverageRatio, 1, '核心路径必须全覆盖');
assert.equal(RETENTION_CUTOFF_MS, 604_800_000, '版本切换时机必须 = p90 最后活跃 7 天');
assert.equal(CAPACITY_CAP_BYTES, ORIGIN_QUOTA_BYTES * CAPACITY_RATIO, '容量上限必须 = 配额 × 比例');
assert.equal(r.capacity.finalBytes <= r.capacity.capBytes, true, 'LRU 后必须回到上限内');
assert.deepEqual(r.capacity.evictKeys, Array.from({ length: 19 }, (_, i) => `pf-img-${String(i + 1).padStart(3, '0')}`));
assert.ok(r.capacity.retainedCoreIds.includes('api-product') && r.capacity.retainedCoreIds.includes('r-shell'));
assert.deepEqual(r.versionSwitch.deleteCaches, [
  'shop-cache-v1', 'shop-cache-v2', 'shop-cache-v4', 'shop-cache-v4-user-u-88',
]);
assert.deepEqual(r.logout.deleteCaches, ['shop-cache-v4-user-u-88', 'shop-cache-v5-user-u-88']);
assert.equal(r.update.chosenMode, 'wait-tabs');
assert.equal(r.update.runs.find((x) => x.mode === 'immediate').interruptions, 2);
assert.equal(r.update.runs.find((x) => x.mode === 'wait-tabs').activationDelayMs, 96 * 3600 * 1000);
assert.equal(r.incident.beforeFix.renderable, false);
assert.deepEqual(r.incident.beforeFix.missingData, ['api-product', 'api-reviews']);
assert.equal(r.incident.afterScope.renderable, true);
assert.ok(det.identical && det.signatureEqual, '两次重放决策必须一致');

// 再独立重算一次 LRU，确认纯函数与报告同构
const scope = planCacheScope(SCENARIO_MANIFEST, { scope: 'core' });
const replay = lruEvictionPlan(buildLruEntries(scope), CAPACITY_CAP_BYTES);
assert.deepEqual(replay.evictKeys, r.capacity.evictKeys, '独立重算 LRU 决策必须相同');

line('全部断言通过 ✔');
