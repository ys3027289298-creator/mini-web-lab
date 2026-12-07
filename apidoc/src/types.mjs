// API 类型定义的小型 DSL。
// 结构（字段名、类型、可空）只在这里表达；语义不写进代码结构，写在 api.mjs 里紧邻
// endpoint 定义的注释中，由 generate.mjs 和 check-semantics 一起读。

export const string = (opts = {}) => ({ kind: 'string', ...opts });
export const number = (opts = {}) => ({ kind: 'number', ...opts });
export const boolean = (opts = {}) => ({ kind: 'boolean', ...opts });
export const binary = (opts = {}) => ({ kind: 'binary', ...opts });
export const object = (fields) => ({ kind: 'object', fields });
export const array = (item) => ({ kind: 'array', item });

// 可空标记单独一层：文档能标出「可空」，提交检查能据此要求写清「什么情况下为空」
export const nullable = (inner) => ({ ...inner, nullable: true });

export function endpoint({ method, path, request, response, contentType = null } = {}) {
  const m = String(method ?? '').toUpperCase();
  if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(m)) {
    throw new Error(`bad method: ${method}`);
  }
  if (!path || typeof path !== 'string') throw new Error('endpoint path is required');
  if (!request || request.kind !== 'object') throw new Error(`${path}: request must be an object`);
  if (!response || response.kind !== 'object') throw new Error(`${path}: response must be an object`);
  return { method: m, path, request, response, contentType };
}

export function typeLabel(spec) {
  if (!spec) return 'unknown';
  let base;
  if (spec.kind === 'array') base = `array<${typeLabel(spec.item)}>`;
  else if (spec.kind === 'object') base = 'object';
  else base = spec.kind;
  return spec.nullable ? `${base} | null` : base;
}

// 把类型树摊平成字段路径，数组元素用 [] 后缀：avatars[].size
export function walkFields(spec, prefix = '', out = []) {
  if (!spec) return out;
  if (spec.kind === 'object') {
    for (const [name, child] of Object.entries(spec.fields ?? {})) {
      const path = prefix ? `${prefix}.${name}` : name;
      out.push({
        path,
        spec: child,
        type: typeLabel(child),
        nullable: Boolean(child?.nullable),
        kind: child?.kind,
      });
      walkFields(child, path, out);
    }
  } else if (spec.kind === 'array') {
    walkFields(spec.item, prefix ? `${prefix}[]` : '[]', out);
  }
  return out;
}

// 可空字段的全路径，带 request./response. 段，供注释里的 @field 对齐
export function nullablePaths(endpointSpec) {
  const paths = [];
  for (const section of ['request', 'response']) {
    for (const field of walkFields(endpointSpec[section])) {
      if (field.nullable) paths.push(`${section}.${field.path}`);
    }
  }
  return paths;
}
