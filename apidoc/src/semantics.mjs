// 语义说明覆盖率检查。提交钩子调这里，任何人改类型但不写说明都会被卡住。
//
// 规则：
// - 每个 endpoint 必须有 @summary（一段话说明这个接口做什么、什么时候调）。
// - 每个可空字段必须有一条 @field，且说明非空。可空字段是语义风险最高的字段：
//   结构上只能看出「可能是 null」，看不出「什么情况下是 null」，这正是旧文档栽跟头的地方。
// - @field 不允许指向不存在的字段（防止改了字段名、注释还留在旧名字上）。
// - @field 不要求覆盖非可空字段，语义说明可以是补充性的。

import { walkFields, nullablePaths } from './types.mjs';

export function checkEndpoint(record) {
  const { name, endpoint, summary, fields, hasComment } = record;
  const problems = [];

  if (!hasComment) {
    problems.push({ code: 'missing_comment', message: `${name}: 缺少紧邻的注释块` });
  }
  if (!summary || !summary.trim()) {
    problems.push({ code: 'missing_summary', message: `${name}: 缺少 @summary` });
  }

  const fieldPaths = new Set();
  for (const section of ['request', 'response']) {
    for (const f of walkFields(endpoint[section])) {
      fieldPaths.add(`${section}.${f.path}`);
    }
  }

  const annotated = new Map();
  for (const f of fields) {
    if (annotated.has(f.path)) {
      problems.push({ code: 'duplicate_field', message: `${name}: @field ${f.path} 重复` });
      continue;
    }
    annotated.set(f.path, f);
    if (!fieldPaths.has(f.path)) {
      problems.push({ code: 'unknown_field', message: `${name}: @field ${f.path} 对不上任何字段` });
    }
    if (!f.text || !f.text.trim()) {
      problems.push({ code: 'empty_field_note', message: `${name}: @field ${f.path} 没有说明` });
    }
  }

  const nullable = nullablePaths(endpoint);
  for (const p of nullable) {
    if (!annotated.has(p)) {
      problems.push({
        code: 'missing_nullable_note',
        message: `${name}: 可空字段 ${p} 没有 @field 说明什么情况下为空`,
      });
    }
  }

  const covered = nullable.filter((p) => annotated.has(p));
  return {
    name,
    method: endpoint.method,
    path: endpoint.path,
    ok: problems.length === 0,
    problems,
    nullableCount: nullable.length,
    nullableCovered: covered.length,
    nullablePaths: nullable,
  };
}

export function checkEndpoints(records) {
  const endpoints = records.map(checkEndpoint);
  const totalNullable = endpoints.reduce((n, e) => n + e.nullableCount, 0);
  const coveredNullable = endpoints.reduce((n, e) => n + e.nullableCovered, 0);
  return {
    ok: endpoints.every((e) => e.ok),
    endpoints,
    totals: {
      endpoints: endpoints.length,
      withSummary: endpoints.filter((e) => e.problems.every((p) => p.code !== 'missing_summary')).length,
      nullableFields: totalNullable,
      nullableCovered: coveredNullable,
      coverage: totalNullable === 0 ? 1 : coveredNullable / totalNullable,
    },
  };
}
