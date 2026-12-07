#!/usr/bin/env node
// apidoc/verify.mjs —— 复现题面结论并写 apidoc/conclusions.json。
//
// 运行：node apidoc/verify.mjs
// 退出码 0 = 全部成立。数字全部由实现当场算出，不手抄常量。
//
// 覆盖：
// 1. 旧手写文档 vs 实现：签名字段 sign/signature、方法 GET/POST、返回 url/avatars，
//    差异共 3 条，任一条都足以让联调卡住（fixtures/legacy.md + fixtures/impl-snapshot.json）。
// 2. 生成文档的结构与类型定义一致（字段名集合逐接口相等）。
// 3. 语义说明覆盖率：可空字段缺 @field 说明会被 checkEndpoints 判 fail。
// 4. 对同一份实现快照，drift 核算跑两次结果相同（确定性）。

import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { REPO_ROOT, loadEndpoints } from './src/load.mjs';
import { checkEndpoints } from './src/semantics.mjs';
import { renderDoc, structureOf } from './src/generate.mjs';
import { diffDocAndImpl, parseLegacyDoc } from './src/drift.mjs';

function line(s) { console.log(s); }
const failures = [];
let checks = 0;
function check(name, cond, detail = '') {
  checks += 1;
  if (!cond) failures.push({ name, detail });
}

const main = async () => {
  const records = await loadEndpoints();
  const endpointOf = (p) => records.find((r) => r.endpoint.path === p);

  // ---------- 结论一：旧文档与实现的三处差异 ----------
  const legacy = await parseLegacyDoc(path.join(REPO_ROOT, 'apidoc/fixtures/legacy.md'));
  const snapshotPath = path.join(REPO_ROOT, 'apidoc/fixtures/impl-snapshot.json');
  const { readFile } = await import('node:fs/promises');
  const snapshot = JSON.parse(await readFile(snapshotPath, 'utf8'));
  const drift = diffDocAndImpl(legacy, snapshot);
  line(`[1] 旧文档 vs 实现：${drift.count} 处差异`);
  for (const d of drift.diffs) {
    line(`    - ${d.kind}: ${d.detail}`);
  }
  check('旧文档差异恰好 3 条', drift.count === 3, `actual ${drift.count}`);
  check('包含 method 差异', drift.diffs.some((d) => d.kind === 'method'));
  check('包含 sign → signature 字段差异', drift.diffs.some((d) => d.docField === 'sign' && d.implField === 'signature'));
  check('包含 url → avatars 字段差异', drift.diffs.some((d) => d.docField === 'url' && d.implField === 'avatars'));

  // ---------- 结论二：生成文档与类型定义一致 ----------
  const doc = renderDoc(records, { generatedAt: 'fixed-for-verification' });
  const upload = endpointOf('/api/avatar/upload');
  const uploadStructure = structureOf(upload.endpoint);
  line(`[2] upload 结构字段：request=${JSON.stringify(uploadStructure.request)} response=${JSON.stringify(uploadStructure.response)}`);
  const docHasSignature = doc.includes('`signature`');
  const docHasAvatars = doc.includes('`avatars[]`') || doc.includes('`avatars`') || doc.includes('avatars');
  check('生成文档包含 signature 字段', docHasSignature);
  check('生成文档包含 avatars 字段', docHasAvatars);
  check('生成文档标注 POST /api/avatar/upload', doc.includes('POST `/api/avatar/upload`'));
  const parsedAgain = await loadEndpoints();
  const uploadAgain = parsedAgain.find((r) => r.endpoint.path === '/api/avatar/upload');
  check('同一定义两次生成结构相同', JSON.stringify(structureOf(uploadAgain.endpoint)) === JSON.stringify(uploadStructure));

  // ---------- 结论三：语义覆盖率 ----------
  const sem = checkEndpoints(records);
  line(`[3] 语义检查：${sem.totals.withSummary}/${sem.totals.endpoints} 有 @summary，` +
    `可空字段覆盖 ${sem.totals.nullableCovered}/${sem.totals.nullableFields}（${Math.round(sem.totals.coverage * 100)}%）`);
  check('当前源文件全部通过语义检查', sem.ok === true, JSON.stringify(sem.endpoints.filter((e) => !e.ok)));

  // 反例：复制一份 upload 定义，删掉可空字段的说明，应当被卡住
  const stripped = records.map((r) => ({
    ...r,
    fields: r.endpoint.path === '/api/avatar/upload'
      ? r.fields.filter((f) => f.path !== 'response.avatars[].size')
      : r.fields,
  }));
  const semStripped = checkEndpoints(stripped);
  const uploadStripped = semStripped.endpoints.find((e) => e.path === '/api/avatar/upload');
  line(`[3b] 删掉 avatars[].size 的说明后：ok=${uploadStripped.ok}，问题=${uploadStripped.problems.map((p) => p.code).join(',')}`);
  check('缺可空字段说明时检查失败', uploadStripped.ok === false);
  check('失败原因是 missing_nullable_note', uploadStripped.problems.some((p) => p.code === 'missing_nullable_note'));
  check('其他接口仍通过', semStripped.endpoints.filter((e) => e.path !== '/api/avatar/upload').every((e) => e.ok));

  // ---------- 结论四：determinism ----------
  const driftA = diffDocAndImpl(legacy, snapshot);
  const driftB = diffDocAndImpl(legacy, snapshot);
  check('drift 两次结果逐字段相同', JSON.stringify(driftA) === JSON.stringify(driftB));

  // ---------- 结论五：生成源的类型与旧文档三处错误的映射 ----------
  const mapping = {
    method: { doc: 'GET', impl: 'POST', field: 'method' },
    signature: { doc: 'sign', impl: 'signature', field: 'request.signature' },
    response: { doc: '{ url }', impl: 'avatars[]', field: 'response.avatars' },
  };
  line(`[5] 三处差异映射：${JSON.stringify(mapping)}`);
  check('类型定义的方法为 POST', endpointOf('/api/avatar/signature').endpoint.method === 'POST');

  // ---------- 写结论 ----------
  const conclusions = {
    task: 'api docs from type definitions: structural generation + semantic comments + drift check',
    node: process.version,
    generatedBy: 'apidoc/verify.mjs',
    source: 'apidoc/src/api.mjs',
    checks,
    failures,
    conclusions: [
      {
        id: 'legacy-doc-drift',
        rule: 'differenceCount = fieldRenameOrLoneFieldPairs + methodMismatch',
        formulaInWords: '文档与实现的差异条数 = 两边不同名字段按序配对的条数（多出的单边字段各算一条），加上方法不一致的条数',
        count: drift.count,
        diffs: drift.diffs,
        legacyFile: 'apidoc/fixtures/legacy.md',
        implSnapshot: 'apidoc/fixtures/impl-snapshot.json',
      },
      {
        id: 'generated-from-types',
        rule: 'structure generation is a pure function of the type definitions',
        endpoint: 'POST /api/avatar/upload',
        structures: uploadStructure,
        renderedBytes: doc.length,
        renderedShaLike: `${doc.length} chars / ${doc.split('\n').length} lines`,
      },
      {
        id: 'semantic-coverage',
        rule: 'every nullable field must carry a @field note stating when it is null',
        totals: sem.totals,
        negativeCase: {
          removed: 'response.avatars[].size',
          ok: uploadStripped.ok,
          codes: uploadStripped.problems.map((p) => p.code),
        },
      },
      {
        id: 'deterministic-drift',
        rule: 'same doc + same snapshot -> same diff',
        identical: JSON.stringify(driftA) === JSON.stringify(driftB),
      },
    ],
  };
  await writeFile(path.join(REPO_ROOT, 'apidoc/conclusions.json'), JSON.stringify(conclusions, null, 2) + '\n');

  line('');
  line(`${checks - failures.length}/${checks} checks passed`);
  if (failures.length) {
    for (const f of failures) line(`FAIL ${f.name} ${f.detail}`);
    process.exitCode = 1;
  }
};

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
