// 从 api.mjs 的导出与紧邻注释里抽 endpoint 定义。
// 这是文档生成、语义覆盖率检查、文档-实现差异核算三件事的共同入口。

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, '../..');
export const DEFAULT_SOURCE = path.join(HERE, 'api.mjs');

// 从注释块里抽 @summary / @field 行。@field 的路径形如 response.avatars[].size。
export function parseAnnotations(commentBody) {
  const annotations = { summary: null, fields: [], other: [] };
  for (const rawLine of commentBody.split('\n')) {
    const line = rawLine.replace(/^\s*\*\s?/, '').trim();
    if (!line.startsWith('@')) continue;
    const m = /^@(\w+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const [, tag, rest] = m;
    if (tag === 'summary') {
      annotations.summary = rest.trim();
    } else if (tag === 'field') {
      // 路径在前，说明在后；路径里可能带 [].
      const f = /^(\S+)\s+(.+)$/.exec(rest);
      if (f) annotations.fields.push({ path: f[1], text: f[2].trim() });
      else annotations.fields.push({ path: rest.trim(), text: '' });
    } else {
      annotations.other.push({ tag, text: rest.trim() });
    }
  }
  return annotations;
}

// 把源码里「导出名 -> 紧邻的 /** */ 注释 + endpoint(...) 源码」配起来。
// 只做静态解析，不执行源文件；避免检查本身依赖运行时。
export function splitExports(source) {
  const out = [];
  const re = /\/\*\*([\s\S]*?)\*\/\s*export\s+const\s+(\w+)\s*=\s*endpoint\(\{/g;
  let m;
  while ((m = re.exec(source))) {
    out.push({ name: m[2], comment: m[1], index: m.index });
  }
  return out;
}

// 从 endpoint({...}) 的源码里拉出 method / path（给注释与结构对齐用）。
export function endpointHead(source, fromIndex) {
  const chunk = source.slice(fromIndex);
  const method = /method:\s*['"`]([A-Za-z]+)['"`]/.exec(chunk)?.[1] ?? null;
  const endpointPath = /path:\s*['"`]([^'"`]+)['"`]/.exec(chunk)?.[1] ?? null;
  return { method: method?.toUpperCase() ?? null, path: endpointPath };
}

// 加载运行时的 endpoint 定义，并把静态注释配上去。
export async function loadEndpoints(sourcePath = DEFAULT_SOURCE) {
  const source = await readFile(sourcePath, 'utf8');
  const annotations = splitExports(source);
  const mod = await import(`${sourcePath}?t=${Date.now()}`);
  const names = Object.keys(mod).filter((k) => typeof mod[k]?.path === 'string');
  // ESM 命名空间的键按名字排序，这里回到源文件里的定义顺序
  return names
    .map((name) => ({ name, staticInfo: annotations.find((a) => a.name === name) }))
    .sort((a, b) => (a.staticInfo?.index ?? Infinity) - (b.staticInfo?.index ?? Infinity))
    .map(({ name, staticInfo }) => {
      const ann = staticInfo
        ? parseAnnotations(staticInfo.comment)
        : { summary: null, fields: [], other: [] };
      return {
        name,
        endpoint: mod[name],
        summary: ann.summary,
        fields: ann.fields,
        other: ann.other,
        hasComment: Boolean(staticInfo),
        sourceIndex: staticInfo?.index ?? null,
        sourceFile: path.relative(REPO_ROOT, sourcePath),
      };
    });
}
