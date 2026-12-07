#!/usr/bin/env node
// 每周一次的文档-实现差异核算。
//
// 用法：node apidoc/drift.mjs [抓包快照路径] [--max N]
//   默认快照：apidoc/fixtures/impl-snapshot.json
//   --max N   容忍的差异条数，默认 0；超过则以退出码 1 结束，周报里能直接看到红色。
//
// 比对口径：文档字段名集合 vs 实现抓包的字段名集合。
// 两边不同名的字段按出现顺序配对，每对算 1 条；落单字段每个算 1 条；方法不一致单独算 1 条。
// 输出的 count 就是差异条数，不取整、不折算比例。

import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { REPO_ROOT, loadEndpoints } from './src/load.mjs';
import { diffDocAndImpl } from './src/drift.mjs';

const DEFAULT_SNAPSHOT = path.join(REPO_ROOT, 'apidoc/fixtures/impl-snapshot.json');

// 文档侧从生成器的结构快照来，而不是重新手写一份：结构永远跟类型定义同步。
function docFromEndpoints(records) {
  return {
    endpoints: records.map((r) => ({
      method: r.endpoint.method,
      path: r.endpoint.path,
      request: Object.keys(r.endpoint.request.fields ?? {}),
      response: Object.keys(r.endpoint.response.fields ?? {}),
    })),
  };
}

const main = async () => {
  const args = process.argv.slice(2);
  const maxIndex = args.indexOf('--max');
  const max = maxIndex >= 0 ? Number(args[maxIndex + 1]) : 0;
  const positionals = args.filter((a, i) => i !== maxIndex && i !== maxIndex + 1 && !a.startsWith('--'));
  const snapshotPath = positionals[0] ?? DEFAULT_SNAPSHOT;

  const records = await loadEndpoints();
  const snapshot = JSON.parse(await readFile(path.resolve(snapshotPath), 'utf8'));
  const drift = diffDocAndImpl(docFromEndpoints(records), snapshot);

  console.log(`文档 vs 实现：${drift.count} 处差异（阈值 ${max}）`);
  for (const d of drift.diffs) console.log(`  - ${d.kind}: ${d.detail}`);
  if (drift.diffs.length === 0) console.log('  文档与抓包快照一致');
  if (drift.skipped.length) {
    console.log(`  未核对（快照未覆盖）：${drift.skipped.join(', ')}`);
  }
  if (drift.count > max) process.exitCode = 1;
};

main().catch((err) => { console.error(err); process.exitCode = 1; });
