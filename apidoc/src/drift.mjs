// 文档与实现的差异核算。
//
// 输入：
// - 文档侧：旧手写文档解析出的接口描述，或新生成文档的结构快照；
// - 实现侧：真实请求的抓包快照（method / path / 顶层 request 字段名 / 顶层 response 字段名）。
//
// 口径（对应题面「差的个数就是差异条数」）：
// 两边字段名先取交集（同名字段视为一致），剩下的文档字段与实现字段按出现顺序配对；
// 每一对「文档叫 A、实现叫 B」算 1 条字段差异，多出来的单边字段每个也算 1 条。
// 方法不一致单独算 1 条。嵌套字段（avatars[].size 等）属于 avatars 这一条差异的细节，
// 在 detail 里列出，不重复计数。

// 解析旧手写文档：只认带「方法/路径」头的接口节。
export async function parseLegacyDoc(filePath) {
  const { readFile } = await import('node:fs/promises');
  const text = await readFile(filePath, 'utf8');
  const sections = text.split(/^## /m).slice(1);
  const result = { endpoints: [] };
  for (const sec of sections) {
    const title = sec.split('\n')[0].trim();
    const method = /^\s*(?:方法|Method)[:：]\s*([A-Z]+)/mi.exec(sec)?.[1] ?? null;
    const endpointPath = /^\s*(?:路径|Path)[:：]\s*`?([/][^\s`]+)`?/mi.exec(sec)?.[1] ?? null;
    if (!method || !endpointPath) continue;
    const req = /^### 请求字段[\s\S]*?(?=^### |$(?![\s\S]))/m.exec(sec)?.[0] ?? '';
    const res = /^### (响应|返回值)字段[\s\S]*?(?=^### |$(?![\s\S]))/m.exec(sec)?.[0] ?? '';
    result.endpoints.push({
      title,
      method: method.toUpperCase(),
      path: endpointPath,
      request: fieldNamesFromMarkdown(req),
      response: fieldNamesFromMarkdown(res),
    });
  }
  return result;
}

function fieldNamesFromMarkdown(block) {
  const names = new Set();
  for (const line of block.split('\n')) {
    // 表格行：| `sign` | string | ...
    const table = /^\s*\|\s*`([^`]+)`/.exec(line);
    if (table) { names.add(table[1]); continue; }
    // 列表行：- `url`: string
    const list = /^\s*[-*]\s*`([^`]+)`/.exec(line);
    if (list) names.add(list[1]);
  }
  return [...names];
}

// 抓包快照：{ endpoints: [{ method, path, requestFields[], responseFields[], responseNotes? }] }
export function normaliseSnapshot(snapshot) {
  const list = snapshot.endpoints ?? [];
  return list.map((e) => ({
    method: String(e.method ?? '').toUpperCase(),
    path: e.path,
    request: new Set((e.requestFields ?? []).map(String)),
    response: new Set((e.responseFields ?? []).map(String)),
    responseNotes: e.responseNotes ?? null,
  }));
}

// 交集之外的字段按顺序配对：每一对算 1 条，落单的每个算 1 条。
function pairMismatches(docFields, implFields) {
  const both = [...docFields].filter((f) => implFields.has(f));
  const docOnly = [...docFields].filter((f) => !both.includes(f));
  const implOnly = [...implFields].filter((f) => !both.includes(f));
  const pairs = [];
  const n = Math.max(docOnly.length, implOnly.length);
  for (let i = 0; i < n; i++) {
    pairs.push({ doc: docOnly[i] ?? null, impl: implOnly[i] ?? null });
  }
  return { both, pairs, docOnly, implOnly };
}

// 文档 vs 实现差异。
// 只比对抓包快照覆盖到的接口。快照没抓到的接口记入 skipped（未核对），
// 不算差异——否则每周核算会被「这周没抓这个接口」误报成文档出了问题。
export function diffDocAndImpl(doc, snapshot) {
  const impls = normaliseSnapshot(snapshot);
  const diffs = [];
  const skipped = [];
  for (const d of doc.endpoints ?? []) {
    const impl = impls.find((e) => e.path === d.path);
    if (!impl) {
      skipped.push(d.path);
      continue;
    }
    if (d.method !== impl.method) {
      diffs.push({
        kind: 'method',
        path: d.path,
        field: 'method',
        detail: `文档 ${d.method}，实现 ${impl.method}`,
      });
    }
    for (const section of ['request', 'response']) {
      const { pairs } = pairMismatches(new Set(d[section]), impl[section]);
      for (const p of pairs) {
        diffs.push({
          kind: 'field',
          path: d.path,
          section,
          docField: p.doc,
          implField: p.impl,
          field: p.impl ?? p.doc,
          detail: p.doc && p.impl
            ? `${section}: 文档叫 ${p.doc}，实现叫 ${p.impl}`
            : p.doc
              ? `${section}: 文档多出字段 ${p.doc}`
              : `${section}: 实现多出字段 ${p.impl}`,
          nestedNotes: section === 'response' && p.impl && impl.responseNotes?.[p.impl]
            ? impl.responseNotes[p.impl]
            : null,
        });
      }
    }
  }
  return { count: diffs.length, diffs, skipped, covered: (doc.endpoints ?? []).length - skipped.length };
}
