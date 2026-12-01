
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LAYER_ORDER, MAX_CHAIN_DEPTH, DEFAULT_MAX_HATCH_RATIO, DEFAULT_RATIO_TOLERANCE,
  createRegistry, resolveChain, validateRegistry,
  scanSource, lintUsages, lintFiles, escapeHatchBudget,
} from '../src/tokenlint.mjs';

// 走查素材：基础层 6px，语义层「圆角中等」，组件层「按钮圆角」
const layers = {
  base: { 'radius-6': '6px', 'radius-0': '0px' },
  semantic: { 'radius-medium': 'var(--radius-6)', 'radius-none': 'var(--radius-0)' },
  component: { 'button-radius': 'var(--radius-medium)' },
};
const mapping = { 'border-radius': 'button-radius' };
const registry = createRegistry(layers);

test('链长由三层定出，最多三层', () => {
  assert.deepEqual(LAYER_ORDER, ['base', 'semantic', 'component']);
  assert.equal(MAX_CHAIN_DEPTH, 3);
});

test('组件 token 沿三层映射解析到基础值', () => {
  const r = resolveChain(registry, 'button-radius');
  assert.equal(r.value, '6px');
  assert.equal(r.depth, 3);
  assert.deepEqual(r.chain, ['button-radius', 'radius-medium', 'radius-6']);
  assert.deepEqual(r.layers, ['component', 'semantic', 'base']);
});

test('两层链深度为 2', () => {
  const r = resolveChain(registry, 'radius-medium');
  assert.equal(r.depth, 2);
  assert.equal(r.value, '6px');
});

test('基础层直接解析深度为 1', () => {
  const r = resolveChain(registry, 'radius-6');
  assert.equal(r.depth, 1);
  assert.equal(r.value, '6px');
});

test('组件层写死字面量：链未落到基础层，报 BAD_TERMINAL', () => {
  const bad = createRegistry({
    base: { 'radius-6': '6px' },
    semantic: { 'radius-medium': 'var(--radius-6)' },
    component: { 'button-radius': '4px' },
  });
  assert.throws(() => resolveChain(bad, 'button-radius'), (e) => e.code === 'BAD_TERMINAL');
});

test('语义层写死字面量同样拦截', () => {
  const bad = createRegistry({
    base: { 'radius-6': '6px' },
    semantic: { 'radius-medium': '4px' },
    component: { 'button-radius': 'var(--radius-medium)' },
  });
  assert.throws(() => resolveChain(bad, 'button-radius'), (e) => e.code === 'BAD_TERMINAL');
});

test('组件 token 越级直指基础层，报 INVALID_LAYER_REF', () => {
  const bad = createRegistry({
    base: { 'radius-6': '6px' },
    semantic: { 'radius-medium': 'var(--radius-6)' },
    component: { 'button-radius': 'var(--radius-6)' },
  });
  assert.throws(() => resolveChain(bad, 'button-radius'), (e) => e.code === 'INVALID_LAYER_REF');
});

test('指向不存在的 token，报 DANGLING_REF', () => {
  const bad = createRegistry({
    base: {},
    semantic: { 'radius-medium': 'var(--radius-6)' },
    component: { 'button-radius': 'var(--radius-medium)' },
  });
  assert.throws(() => resolveChain(bad, 'button-radius'), (e) => e.code === 'DANGLING_REF');
});

test('未知 token 报 UNKNOWN_TOKEN', () => {
  assert.throws(() => resolveChain(registry, 'nope'), (e) => e.code === 'UNKNOWN_TOKEN');
});

test('validateRegistry 对健康登记册返回空清单', () => {
  assert.deepEqual(validateRegistry(registry), []);
});

test('validateRegistry 确定性收集全部非法 token', () => {
  const bad = createRegistry({
    base: { 'radius-6': '6px' },
    semantic: { 'radius-medium': '4px', 'broken': 'var(--missing)' },
    component: { 'button-radius': 'var(--radius-medium)' },
  });
  const errors = validateRegistry(bad);
  assert.deepEqual(errors.map((e) => e.code), ['BAD_TERMINAL', 'DANGLING_REF', 'BAD_TERMINAL']);
});

test('走查现场：写死 4px 命中 HARDCODED_VALUE，并指出应消费的 token 与解析值 6px', () => {
  const report = lintFiles(registry, [{
    file: 'button.css',
    source: '.btn {\n  border-radius: 4px;\n}\n',
  }], { mapping });
  assert.equal(report.violations.length, 1);
  const v = report.violations[0];
  assert.equal(v.code, 'HARDCODED_VALUE');
  assert.equal(v.line, 2);
  assert.equal(v.expectedToken, 'button-radius');
  assert.equal(v.resolvedValue, '6px');
});

test('修复后消费组件 token，零违规', () => {
  const report = lintFiles(registry, [{
    file: 'button.css',
    source: '.btn {\n  border-radius: var(--button-radius);\n}\n',
  }], { mapping });
  assert.deepEqual(report.violations, []);
});

test('业务引用语义层 token 被 FORBIDDEN_LAYER 拦截', () => {
  const report = lintFiles(registry, [{
    file: 'page.css',
    source: '.x { border-radius: var(--radius-medium); }\n',
  }], { mapping });
  assert.equal(report.violations[0].code, 'FORBIDDEN_LAYER');
  assert.equal(report.violations[0].layer, 'semantic');
});

test('业务引用基础层 token 同样被拦，语义层不被绕过', () => {
  const report = lintFiles(registry, [{
    file: 'page.css',
    source: '.x { border-radius: var(--radius-6); }\n',
  }], { mapping });
  assert.equal(report.violations[0].code, 'FORBIDDEN_LAYER');
  assert.equal(report.violations[0].layer, 'base');
});

test('引用不存在的 token 报 UNKNOWN_TOKEN', () => {
  const report = lintFiles(registry, [{
    file: 'page.css',
    source: '.x { border-radius: var(--ghost); }\n',
  }], { mapping });
  assert.equal(report.violations[0].code, 'UNKNOWN_TOKEN');
});

test('逃生舱：上一行显式声明原因的突破不算违规，但纳入统计', () => {
  const src = [
    '.festival {',
    '  /* @tokenlint-escape reason="春节主题特殊圆角" */',
    '  border-radius: 999px;',
    '}',
  ].join('\n');
  const usages = scanSource('marketing.css', src, { mapping });
  const report = lintUsages(registry, usages, { mapping });
  assert.deepEqual(report.violations, []);
  assert.equal(report.escapeHatches.length, 1);
});

test('逃生舱写在声明行内同样生效', () => {
  const src = ".festival { border-radius: 999px; /* @tokenlint-escape reason='节日主题' */ }\n";
  const report = lintUsages(registry, scanSource('marketing.css', src, { mapping }), { mapping });
  assert.deepEqual(report.violations, []);
  assert.equal(report.escapeHatches.length, 1);
});

test('逃生舱缺 reason 报 HATCH_WITHOUT_REASON，禁止悄悄绕过', () => {
  const src = '/* @tokenlint-escape */\n.festival { border-radius: 999px; }\n';
  const report = lintUsages(registry, scanSource('marketing.css', src, { mapping }), { mapping });
  assert.equal(report.violations[0].code, 'HATCH_WITHOUT_REASON');
  assert.equal(report.escapeHatches.length, 0);
});

test('扫描器跳过未受治理的属性，避免噪音', () => {
  const usages = scanSource('x.css', '.x { color: #ffffff; }\n', { mapping });
  assert.deepEqual(usages, []);
});

test('逃生舱预算：默认上限 5%、容差两成、有效判定线 6%', () => {
  assert.equal(DEFAULT_MAX_HATCH_RATIO, 0.05);
  assert.equal(DEFAULT_RATIO_TOLERANCE, 0.2);
  const files = [{
    file: 'app.css',
    source: Array.from({ length: 100 }, (_, i) =>
      (i < 6
        ? '/* @tokenlint-escape reason="节日主题" */\nborder-radius: 999px;'
        : 'border-radius: var(--button-radius);')).join('\n'),
  }];
  const atLimit = escapeHatchBudget(lintFiles(registry, files, { mapping }));
  assert.equal(atLimit.hatches, 6);
  assert.equal(atLimit.limit, 0.06);
  assert.equal(atLimit.withinBudget, true); // 误差两成内仍算达标

  const over = escapeHatchBudget(lintFiles(registry, [{
    file: 'app.css',
    source: Array.from({ length: 100 }, (_, i) =>
      (i < 7
        ? '/* @tokenlint-escape reason="节日主题" */\nborder-radius: 999px;'
        : 'border-radius: var(--button-radius);')).join('\n'),
  }], { mapping }));
  assert.equal(over.withinBudget, false);
  assert.match(over.advice, /补 component token/);
});

test('没有用法时预算比例为 0，不产生除零', () => {
  const budget = escapeHatchBudget(lintUsages(registry, [], { mapping }));
  assert.equal(budget.ratio, 0);
  assert.equal(budget.withinBudget, true);
});

test('确定性：同一份用法乱序扫两次，越界清单完全一致', () => {
  const files = [
    { file: 'b.css', source: 'border-radius: 4px;\nborder-radius: var(--radius-6);\n' },
    { file: 'a.css', source: '/* @tokenlint-escape */\nborder-radius: 12px;\n' },
    { file: 'c.css', source: 'border-radius: var(--button-radius);\n' },
  ];
  const first = JSON.stringify(lintFiles(registry, files, { mapping }).violations);
  const second = JSON.stringify(lintFiles(registry, [...files].reverse(), { mapping }).violations);
  assert.equal(second, first);
});

test('端到端：从 4px 走查到修复，再到营销页逃生舱与预算统计', () => {
  // 1) 组件库写死 4px，与设计稿 6px 对不上
  const before = lintFiles(registry, [{
    file: 'button.css',
    source: '.btn { border-radius: 4px; }\n',
  }], { mapping });
  assert.equal(before.violations[0].code, 'HARDCODED_VALUE');
  assert.equal(before.violations[0].resolvedValue, '6px');

  // 2) 改为消费组件 token，基础层改 6px 时按钮自动跟随
  const fixed = lintFiles(registry, [{
    file: 'button.css',
    source: '.btn { border-radius: var(--button-radius); }\n',
  }], { mapping });
  assert.deepEqual(fixed.violations, []);

  // 3) 营销页确有突破需求：显式逃生舱 + 原因，不绕过语义；混入正常用法使占比 5%（1/20）
  const marketingSrc = [
    ...Array.from({ length: 19 }, () => 'border-radius: var(--button-radius);'),
    '/* @tokenlint-escape reason="春节主题特殊圆角" */',
    '.festival { border-radius: 999px; }',
  ].join('\n');
  const marketing = lintFiles(registry, [{ file: 'marketing.css', source: marketingSrc }], { mapping });
  assert.deepEqual(marketing.violations, []);
  assert.equal(marketing.escapeHatches.length, 1);
  const budget = escapeHatchBudget(marketing);
  assert.equal(budget.ratio, 0.05);
  assert.equal(budget.withinBudget, true);
});
