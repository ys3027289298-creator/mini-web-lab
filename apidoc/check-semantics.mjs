#!/usr/bin/env node
// 提交前检查：每个接口类型定义必须带语义说明。
//
// 规则（与 .githooks/pre-commit 一致）：
// - 每个 endpoint 必须有 @summary；
// - 每个可空字段必须有 @field 说明「什么情况下为空」；
// - @field 必须指向真实存在的字段（改字段名时注释不能留在旧名字上）。
//
// 退出码 1 = 拒绝提交。这里只读 apidoc/src/api.mjs，不执行网络请求。

import { loadEndpoints } from './src/load.mjs';
import { checkEndpoints } from './src/semantics.mjs';

const main = async () => {
  const records = await loadEndpoints();
  const report = checkEndpoints(records);

  let failed = 0;
  for (const e of report.endpoints) {
    if (e.ok) continue;
    failed += 1;
    console.error(`✗ ${e.method} ${e.path}`);
    for (const p of e.problems) console.error(`    ${p.message}`);
  }

  if (failed > 0) {
    console.error('');
    console.error(`语义说明检查未通过：${failed}/${report.endpoints.length} 个接口缺说明。`);
    console.error('在 apidoc/src/api.mjs 里给对应 endpoint 的注释补上 @summary / @field 后重试。');
    process.exitCode = 1;
    return;
  }

  console.log(`✓ 语义说明检查通过：${report.endpoints.length} 个接口，` +
    `可空字段覆盖 ${report.totals.nullableCovered}/${report.totals.nullableFields}`);
};

main().catch((err) => { console.error(err); process.exitCode = 1; });
