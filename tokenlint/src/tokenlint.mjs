
// tokenlint：设计 token 分层治理
// 三层模型：base（基础层，存字面量）→ semantic（语义层）→ component（组件层，业务唯一可消费层）
// 解析链即一份映射：component 指向 semantic、semantic 指向 base；链长由层级数定出，最多三层

export const LAYER_ORDER = ['base', 'semantic', 'component'];
export const MAX_CHAIN_DEPTH = LAYER_ORDER.length; // 链长由层级数定出，最多三层

export const DEFAULT_MAX_HATCH_RATIO = 0.05; // 逃生舱比例上限：5%
export const DEFAULT_RATIO_TOLERANCE = 0.2; // 上限误差不超过两成（相对容差）

const VAR_RE = /^var\(--([\w-]+)\)$/;
const HATCH_RE = /@tokenlint-escape(?:\s+reason=(["'])(.*?)\1)?/;
const DECL_RE = /([\w-]+)\s*:\s*([^;]+?)\s*(?:;|$)/;

function refNameOf(raw) {
  const m = VAR_RE.exec(String(raw ?? '').trim());
  return m ? m[1] : null;
}

function tokenError(code, message, extra = {}) {
  return Object.assign(new Error(message), { code }, extra);
}

// 由三层映射建登记册，形态即「组件 token → 语义 token → 基础 token」的映射：
// { base: { 'radius-6': '6px' }, semantic: { 'radius-medium': 'var(--radius-6)' }, ... }
export function createRegistry(layers = {}) {
  const entries = new Map();
  for (const layer of LAYER_ORDER) {
    for (const [name, raw] of Object.entries(layers[layer] ?? {})) {
      entries.set(name, { name, layer, raw: String(raw), ref: refNameOf(raw) });
    }
  }
  return { layers: LAYER_ORDER, entries };
}

// 沿映射链解析，返回链上各层与最终基础值；非法链抛带 code 的错误
export function resolveChain(registry, name) {
  const first = registry.entries.get(name);
  if (!first) throw tokenError('UNKNOWN_TOKEN', `未知 token: ${name}`, { token: name });

  const chain = [];
  const seen = new Set();
  let current = first;
  while (current) {
    if (seen.has(current.name)) {
      throw tokenError('CYCLE', `token 引用成环: ${[...seen, current.name].join(' -> ')}`, { token: name });
    }
    seen.add(current.name);
    chain.push(current);
    if (chain.length > MAX_CHAIN_DEPTH) {
      throw tokenError('CHAIN_TOO_DEEP', `解析链超过 ${MAX_CHAIN_DEPTH} 层: ${name}`, { token: name });
    }
    if (!current.ref) break;

    const next = registry.entries.get(current.ref);
    if (!next) {
      throw tokenError('DANGLING_REF', `token ${current.name} 指向不存在的 ${current.ref}`, {
        token: name, target: current.ref,
      });
    }
    const expectedLayer = LAYER_ORDER[LAYER_ORDER.indexOf(current.layer) - 1];
    if (next.layer !== expectedLayer) {
      // 跨层直指（component 越级拿 base）与向上引用都在这里被拦
      throw tokenError(
        'INVALID_LAYER_REF',
        `token ${current.name}（${current.layer} 层）只能引用下一层 ${expectedLayer ?? '无'}，`
          + `实际指向 ${next.layer} 层的 ${next.name}`,
        { token: name, target: next.name },
      );
    }
    current = next;
  }

  // 字面量只允许落在 base 层：semantic/component 写死值等于链在半路终止
  const terminal = chain[chain.length - 1];
  if (terminal.layer !== 'base') {
    throw tokenError(
      'BAD_TERMINAL',
      `字面量只能落在 base 层：${terminal.name} 在 ${terminal.layer} 层写死了 ${terminal.raw}`,
      { token: name },
    );
  }

  return {
    name,
    depth: chain.length,
    chain: chain.map((e) => e.name),
    layers: chain.map((e) => e.layer),
    value: terminal.raw,
  };
}

// 全量校验登记册，返回确定性的错误清单（按 token 插入顺序）
export function validateRegistry(registry) {
  const errors = [];
  for (const name of registry.entries.keys()) {
    try {
      resolveChain(registry, name);
    } catch (e) {
      errors.push({ code: e.code, token: name, message: e.message });
    }
  }
  return errors;
}

function tryResolve(registry, name) {
  try {
    return resolveChain(registry, name);
  } catch {
    return null;
  }
}

// 扫描单文件源码，只产出受治理的用法：映射内属性，或任何 var() 引用
// 逃生舱标记：@tokenlint-escape reason="原因"，可写在声明行内或上一行
export function scanSource(file, source, { mapping = {} } = {}) {
  const usages = [];
  let pendingHatch = null;
  String(source).split(/\r?\n/).forEach((text, i) => {
    const line = i + 1;
    // 先识别逃生舱标记，再剥注释匹配声明，否则行内标记会被一起剥掉
    const hatchMatch = HATCH_RE.exec(text);
    const hatch = hatchMatch ? { file, line, reason: hatchMatch[2] ?? '' } : null;
    const code = text.replace(/\/\*.*?\*\//g, '').replace(/\/\/.*$/, '');
    const decl = DECL_RE.exec(code);
    if (decl) {
      const property = decl[1].trim();
      const raw = decl[2].trim();
      if (refNameOf(raw) !== null || mapping[property]) {
        usages.push({ file, line, property, raw, escapeHatch: hatch ?? pendingHatch });
      }
      pendingHatch = null;
    } else if (hatch) {
      pendingHatch = hatch; // 独占一行的逃生舱注释，作用于下一条声明
    } else if (code.trim()) {
      pendingHatch = null;
    }
  });
  return usages;
}

// 对用法清单执行消费限制规则；违规按 文件/行/规则码 排序，保证输出确定性
export function lintUsages(registry, usages, { mapping = {} } = {}) {
  const violations = [];
  const escapeHatches = [];

  for (const u of usages) {
    const hatch = u.escapeHatch ?? null;
    if (hatch) {
      if (!hatch.reason || !hatch.reason.trim()) {
        violations.push({
          file: u.file, line: u.line, code: 'HATCH_WITHOUT_REASON', property: u.property,
          message: '逃生舱必须显式声明 reason，禁止无注释绕过',
        });
      } else {
        escapeHatches.push(u); // 显式声明且有原因：合法突破，纳入统计
      }
      continue;
    }

    const refName = refNameOf(u.raw);
    if (refName === null) {
      // 字面量：该属性存在对应组件 token 时即违规（按钮写死 4px 的走查场景）
      const expectedToken = mapping[u.property];
      if (expectedToken) {
        const resolved = tryResolve(registry, expectedToken);
        violations.push({
          file: u.file, line: u.line, code: 'HARDCODED_VALUE', property: u.property, raw: u.raw,
          expectedToken, resolvedValue: resolved?.value ?? null,
          message: `禁止写死 ${u.raw}，请消费组件 token var(--${expectedToken})`
            + (resolved ? `（解析值 ${resolved.value}）` : ''),
        });
      }
      continue;
    }

    const entry = registry.entries.get(refName);
    if (!entry) {
      violations.push({
        file: u.file, line: u.line, code: 'UNKNOWN_TOKEN', property: u.property, token: refName,
        message: `引用了不存在的 token: ${refName}`,
      });
    } else if (entry.layer !== 'component') {
      violations.push({
        file: u.file, line: u.line, code: 'FORBIDDEN_LAYER', property: u.property, token: refName,
        layer: entry.layer,
        message: `业务只能消费 component 层 token，${refName} 属于 ${entry.layer} 层（仅供内部解析）`,
      });
    }
  }

  violations.sort((a, b) =>
    (a.file || '').localeCompare(b.file || '') || a.line - b.line || a.code.localeCompare(b.code));
  return { total: usages.length, violations, escapeHatches, usages };
}

// 文件入口：先按文件名排序再扫描，调用方乱序传入也得到同一份清单
export function lintFiles(registry, files, opts = {}) {
  const ordered = [...files].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  const usages = ordered.flatMap((f) => scanSource(f.file, f.source, opts));
  return lintUsages(registry, usages, opts);
}

// 逃生舱预算：标称上限默认 5%，两成容差后有效判定线为 5% × 1.2 = 6%
// 超线意味着设计系统覆盖不足，该补 component token，而不是放任绕过
export function escapeHatchBudget(report, {
  maxRatio = DEFAULT_MAX_HATCH_RATIO,
  tolerance = DEFAULT_RATIO_TOLERANCE,
} = {}) {
  const total = report.total;
  const hatches = report.escapeHatches.length;
  const ratio = total === 0 ? 0 : hatches / total;
  const limit = maxRatio * (1 + tolerance);
  const withinBudget = ratio <= limit;
  return {
    total,
    hatches,
    ratio,
    maxRatio,
    tolerance,
    limit,
    withinBudget,
    advice: withinBudget
      ? null
      : '逃生舱占比超上限，说明设计系统覆盖不足，应补 component token，而不是放任绕过',
  };
}
