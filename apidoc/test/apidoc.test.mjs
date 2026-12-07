import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAnnotations, splitExports, endpointHead } from '../src/load.mjs';
import { checkEndpoints, checkEndpoint } from '../src/semantics.mjs';
import { diffDocAndImpl } from '../src/drift.mjs';
import { renderDoc } from '../src/generate.mjs';
import { loadEndpoints } from '../src/load.mjs';
import { object, string, number, nullable, array, endpoint, walkFields } from '../src/types.mjs';
import path from 'node:path';
import { REPO_ROOT } from '../src/load.mjs';

// 一条与题面完全对应的反例：文档写 GET / sign / url，实现是 POST / signature / avatars。
const LEGACY_DOC = {
  endpoints: [{
    method: 'GET',
    path: '/api/avatar/upload',
    request: ['file', 'sign'],
    response: ['url'],
  }],
};
const SNAPSHOT = {
  endpoints: [{
    method: 'POST',
    path: '/api/avatar/upload',
    requestFields: ['file', 'signature'],
    responseFields: ['avatars'],
  }],
};

test('三处差异的条数就是 3，不是按比例折算', () => {
  const d = diffDocAndImpl(LEGACY_DOC, SNAPSHOT);
  assert.equal(d.count, 3);
  assert.deepEqual(d.skipped, []);
  assert.ok(d.diffs.some((x) => x.kind === 'method'));
  assert.ok(d.diffs.some((x) => x.docField === 'sign' && x.implField === 'signature'));
  assert.ok(d.diffs.some((x) => x.docField === 'url' && x.implField === 'avatars'));
});

test('文档与实现一致时差异为 0', () => {
  const doc = { endpoints: [{ method: 'POST', path: '/x', request: ['a'], response: ['b'] }] };
  const snap = { endpoints: [{ method: 'POST', path: '/x', requestFields: ['a'], responseFields: ['b'] }] };
  assert.equal(diffDocAndImpl(doc, snap).count, 0);
});

test('快照没抓到的接口不算差异，只记为未核对', () => {
  const doc = { endpoints: [
    { method: 'GET', path: '/a', request: [], response: [] },
    { method: 'GET', path: '/b', request: [], response: [] },
  ] };
  const snap = { endpoints: [{ method: 'GET', path: '/a', requestFields: [], responseFields: [] }] };
  const d = diffDocAndImpl(doc, snap);
  assert.equal(d.count, 0);
  assert.deepEqual(d.skipped, ['/b']);
});

test('同一份输入两次核算逐字段相同', () => {
  const a = diffDocAndImpl(LEGACY_DOC, SNAPSHOT);
  const b = diffDocAndImpl(LEGACY_DOC, SNAPSHOT);
  assert.deepEqual(a, b);
});

test('解析注释：@summary 与 @field 分开', () => {
  const a = parseAnnotations('\n * @summary 做一件事\n * @field response.a 为 null 表示没有\n * 普通说明\n ');
  assert.equal(a.summary, '做一件事');
  assert.deepEqual(a.fields, [{ path: 'response.a', text: '为 null 表示没有' }]);
});

test('注释与端点的静态配对按源文件顺序', () => {
  const src = [
    '/** @summary 第一个 */',
    'export const a = endpoint({ method: "GET", path: "/a" });',
    '/** @summary 第二个 */',
    'export const b = endpoint({ method: "POST", path: "/b" });',
  ].join('\n');
  const exports = splitExports(src);
  assert.deepEqual(exports.map((e) => e.name), ['a', 'b']);
  assert.equal(endpointHead(src, exports[1].index).method, 'POST');
});

// 用构造出来的 endpoint 验证语义门禁：可空字段没说明必须被卡住
const rec = (name, spec, fields, summary = 's') => ({ name, endpoint: spec, summary, fields, hasComment: true });
const base = endpoint({
  method: 'POST',
  path: '/up',
  request: object({ file: string(), signature: string() }),
  response: object({ avatars: array(object({ size: nullable(string()), link: string() })) }),
});

test('可空字段缺说明被卡住', () => {
  const r = checkEndpoint(rec('upload', base, [
    { path: 'response.avatars', text: '列表' },
  ]));
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.code === 'missing_nullable_note'));
  assert.equal(r.nullableCount, 1);
  assert.equal(r.nullableCovered, 0);
});

test('可空字段有说明则放行', () => {
  const r = checkEndpoint(rec('upload', base, [
    { path: 'response.avatars', text: '列表' },
    { path: 'response.avatars[].size', text: '为 null 表示原图' },
  ]));
  assert.equal(r.ok, true);
  assert.equal(r.nullableCovered, 1);
});

test('@field 指向不存在的字段被卡住（改字段名后注释残留）', () => {
  const r = checkEndpoint(rec('upload', base, [
    { path: 'response.avatars[].size', text: '为 null 表示原图' },
    { path: 'response.avatars[].linkk', text: '拼错的字段' },
  ]));
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.code === 'unknown_field'));
});

test('缺 @summary 被卡住', () => {
  const r = checkEndpoint(rec('upload', base, [
    { path: 'response.avatars[].size', text: '为 null 表示原图' },
  ], null));
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.code === 'missing_summary'));
});

test('与致命字段说明守卫相同的覆盖率口径', () => {
  const report = checkEndpoints([
    rec('upload', base, [
      { path: 'response.avatars[].size', text: '为 null 表示原图' },
    ]),
  ]);
  assert.equal(report.totals.nullableFields, 1);
  assert.equal(report.totals.nullableCovered, 1);
  assert.equal(report.totals.coverage, 1);
});

test('数组字段路径带 []，嵌套对象用点号', () => {
  const spec = object({ a: array(object({ b: string() })), c: nullable(number()) });
  const paths = walkFields(spec).map((f) => f.path);
  assert.deepEqual(paths, ['a', 'a[].b', 'c']);
});

test('生成文档包含方法、路径与字段，不含硬编码的旧名 sign', async () => {
  const records = await loadEndpoints();
  const doc = renderDoc(records);
  assert.ok(doc.includes('POST `/api/avatar/upload`'));
  assert.ok(doc.includes('`signature`'));
  assert.ok(doc.includes('`avatars[].size`'));
  assert.ok(doc.includes('`avatars[].link`'));
  assert.ok(!doc.includes('| `sign` |'));
});

test('生成源的语义说明覆盖率是 100%', async () => {
  const report = checkEndpoints(await loadEndpoints());
  assert.equal(report.ok, true);
  assert.equal(report.totals.coverage, 1);
});

test('旧文档 fixtures 解析出的字段名与文档一致', async () => {
  const { parseLegacyDoc } = await import('../src/drift.mjs');
  const legacy = await parseLegacyDoc(path.join(REPO_ROOT, 'apidoc/fixtures/legacy.md'));
  assert.equal(legacy.endpoints.length, 1);
  assert.equal(legacy.endpoints[0].method, 'GET');
  assert.deepEqual(legacy.endpoints[0].request, ['file', 'sign']);
  assert.deepEqual(legacy.endpoints[0].response, ['url']);
});
