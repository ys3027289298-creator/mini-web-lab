#!/usr/bin/env node
// 从类型定义生成 apidoc/API.md。
// 用法：node apidoc/generate.mjs [--check]
//   --check  只校验生成产物是否与当前源一致（CI/提交钩子用），不写文件。
//
// 结构全部来自 apidoc/src/api.mjs 的类型定义；语义来自紧邻的 @summary / @field 注释。
// 生成前先跑语义检查：缺说明的源文件直接拒绝生成，避免产出一份「结构对、语义空」的文档。

import { writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { REPO_ROOT, loadEndpoints } from './src/load.mjs';
import { checkEndpoints } from './src/semantics.mjs';
import { renderDoc } from './src/generate.mjs';

const OUTPUT = path.join(REPO_ROOT, 'apidoc/API.md');

const main = async () => {
  const checkOnly = process.argv.includes('--check');
  const records = await loadEndpoints();
  const sem = checkEndpoints(records);
  if (!sem.ok) {
    for (const e of sem.endpoints) {
      for (const p of e.problems) console.error(`✗ ${p.message}`);
    }
    console.error(`语义检查未通过（可空字段覆盖 ${sem.totals.nullableCovered}/${sem.totals.nullableFields}），拒绝生成。`);
    process.exitCode = 1;
    return;
  }

  // --check 模式不写时间戳，保证生成产物可逐字节比较；正常生成也不写，
  // 文档应随源文件变化而变化，而不是随生成时间变化。
  const rendered = renderDoc(records, { generatedAt: null });

  if (checkOnly) {
    let existing = '';
    try { existing = await readFile(OUTPUT, 'utf8'); } catch { /* 不存在时按不一致处理 */ }
    if (existing !== rendered) {
      console.error(`✗ ${path.relative(REPO_ROOT, OUTPUT)} 与类型定义不一致，请运行 npm run docs:api`);
      process.exitCode = 1;
      return;
    }
    console.log(`✓ ${path.relative(REPO_ROOT, OUTPUT)} 与类型定义一致（${records.length} 个接口，可空字段覆盖 100%）`);
    return;
  }

  await writeFile(OUTPUT, rendered);
  console.log(`✓ 已生成 ${path.relative(REPO_ROOT, OUTPUT)}：${records.length} 个接口，` +
    `可空字段语义覆盖 ${sem.totals.nullableCovered}/${sem.totals.nullableFields}`);
};

main().catch((err) => { console.error(err); process.exitCode = 1; });
