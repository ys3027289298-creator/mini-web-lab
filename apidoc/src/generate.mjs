// 从类型定义生成 API.md。结构从类型来，语义从紧邻注释的 @summary / @field 来。
// 手写部分只允许出现在 api 源文件的注释里，生成产物不要手改。

import { walkFields, typeLabel } from './types.mjs';

const EXAMPLE_BASE = 'https://example.com';

// 示例只从类型定义推出来：GET 给出 URL，带请求体的方法给出 curl。
// 手写示例会和字段名一起过期（旧文档连方法都写错），这里不重复那条路。
function examplesFor(e) {
  const url = `${EXAMPLE_BASE}${e.path}`;
  if (e.method === 'GET' && e.contentType === null) {
    return [`curl '${url}'`];
  }
  const fields = walkFields(e.request);
  if (e.contentType === 'multipart/form-data') {
    const parts = fields.map((f) => f.kind === 'binary'
      ? `  -F '${f.path}=@me.png;type=image/png'`
      : `  -F '${f.path}=<${f.path}>'`);
    return [[`curl -X ${e.method} '${url}'`, ...parts].join(' \\\n')];
  }
  const body = fields.map((f) => `"${f.path}":"${f.kind === 'number' ? '0' : 'string'}"`).join(',');
  return [`curl -X ${e.method} '${url}' \\\n  -H 'content-type: ${e.contentType ?? 'application/json'}' \\\n  -d '{${body}}'`];
}

function cell(text) {
  return String(text ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\n/g, ' ')
    .trim();
}

function annotate(spec, section, notes) {
  const out = [];
  walkFields(spec, '', out);
  for (const f of out) {
    f.note = notes.get(`${section}.${f.path}`)?.text ?? '';
  }
  return out;
}

function sectionTable(spec, section, notes) {
  const annotated = annotate(spec, section, notes);
  const lines = ['| 字段 | 类型 | 可空 | 说明 |', '| --- | --- | --- | --- |'];
  for (const f of annotated) {
    lines.push(`| \`${f.path}\` | \`${cell(f.type)}\` | ${f.nullable ? '是' : '否'} | ${cell(f.note)} |`);
  }
  return lines.join('\n') + '\n';
}

export function renderDoc(records, { title = 'HTTP API', generatedAt = null } = {}) {
  const notesByEndpoint = new Map(
    records.map((r) => [r.endpoint.path, new Map(r.fields.map((f) => [f.path, f]))]),
  );

  const lines = [];
  lines.push(`# ${title}`, '');
  lines.push('> 本文件由 `apidoc/generate.mjs` 从 `apidoc/src/api.mjs` 生成，不要手改。');
  lines.push('> 结构字段来自类型定义；语义说明来自类型定义旁的注释。');
  lines.push('> 每周用 `npm run docs:drift -- <抓包快照>` 核对文档与实现是否一致。');
  if (generatedAt) lines.push('', `_生成时间：${generatedAt}_`);
  lines.push('');

  lines.push('## 接口总览', '');
  lines.push('| 方法 | 路径 | 说明 |', '| --- | --- | --- |');
  for (const r of records) {
    lines.push(`| ${r.endpoint.method} | \`${r.endpoint.path}\` | ${cell(r.summary ?? '')} |`);
  }
  lines.push('');

  for (const r of records) {
    const e = r.endpoint;
    const notes = notesByEndpoint.get(e.path) ?? new Map();
    lines.push(`## ${e.method} \`${e.path}\``, '');
    if (r.summary) lines.push(`**语义：** ${r.summary}`, '');

    if (e.contentType) {
      lines.push(`请求体类型：\`${e.contentType}\``, '');
    }

    lines.push('### 请求字段', '');
    const reqFields = walkFields(e.request);
    if (!reqFields.length) {
      lines.push('_无字段_', '');
    } else {
      lines.push(sectionTable(e.request, 'request', notes).trimEnd(), '');
    }

    lines.push('### 响应字段', '');
    lines.push(sectionTable(e.response, 'response', notes).trimEnd(), '');

    const examples = examplesFor(e);
    if (examples.length) {
      lines.push('### 示例', '', '```bash', ...examples.map((x) => `${x}`), '```', '');
    }
  }

  return lines.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\n$/, '') + '\n';
}

// 生成文档的结构快照：字段路径集合，供 drift 与语义检查复用。
export function structureOf(endpoint) {
  return {
    request: walkFields(endpoint.request).map((f) => f.path),
    response: walkFields(endpoint.response).map((f) => f.path),
    requestTypes: Object.fromEntries(walkFields(endpoint.request).map((f) => [f.path, typeLabel(f.spec)])),
    responseTypes: Object.fromEntries(walkFields(endpoint.response).map((f) => [f.path, typeLabel(f.spec)])),
  };
}
