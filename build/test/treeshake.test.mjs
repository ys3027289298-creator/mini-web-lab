
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  findWildcardExports,
  scanReferences,
  leakAnalysis,
  judgeLeak,
  comparePlans,
} from '../src/treeshake.mjs';

const refs = (n, dynamic = 0, resolvable = 0) => Array.from({ length: n }, (_, i) => ({
  file: 'pages/a.vue',
  line: i + 1,
  column: 1,
  kind: i < dynamic ? 'dynamic' : 'static',
  site: 'tag',
  name: i < resolvable ? 'perm' : i < dynamic ? 'runtime' : `Comp${i}`,
}));

test('通配导出与按需导出分开识别', () => {
  const found = findWildcardExports([
    { path: 'main.js', source: "import { createApp } from 'vue'\nexport * from './components'\n" },
    { path: 'ok.js', source: "export * as all from './components'\nexport { Button } from './components'\n" },
  ]);
  assert.deepEqual(found.map((x) => [x.file, x.line, x.form, x.target]), [
    ['main.js', 2, 'star', './components'],
    ['ok.js', 1, 'namespace', './components'],
  ]);
});

test('扫描区分静态与动态组件引用', () => {
  const scan = scanReferences([{
    path: 'pages/a.vue',
    source: [
      "import { Button } from '@/components'",
      "<template><Card /><component :is=\"view\" /></template>",
      "const ok = components['Dialog']",
      "const bad = components[name]",
      "router.addRoute({ component: resolveComponent('Heavy') })",
      "const lazy = import(`./pages/${page}`)",
      "const mod = import('./fixed.mjs')",
    ].join('\n'),
  }]);
  const kinds = scan.map((r) => `${r.kind}:${r.site}:${r.name}`);
  assert.ok(kinds.includes('static:import:Button'));
  assert.ok(kinds.includes('static:tag:Card'));
  assert.ok(kinds.includes('static:access:Dialog'));
  assert.ok(kinds.includes('dynamic:is:view'));
  assert.ok(kinds.includes('dynamic:access:name'));
  assert.ok(kinds.includes('static:resolve:Heavy'));
  assert.ok(kinds.includes('dynamic:dynamic-import:`./pages/${page}`'));
  assert.equal(scan.some((r) => r.name === './fixed.mjs'), false);
  assert.equal(scan.some((r) => r.name === 'Component'), false);
});

test('扫描位置准确', () => {
  const scan = scanReferences([{ path: 'x.js', source: '\n\n  const a = import(view)\n' }]);
  assert.deepEqual(scan.map((r) => [r.line, r.column]), [[3, 13]]);
});

test('自定义注册表命名', () => {
  const src = [{ path: 'x.js', source: 'const a = widgets[k]\nconst b = list[i]\n' }];
  assert.deepEqual(scanReferences(src, { registry: /widgets$/ }).map((r) => `${r.kind}:${r.name}`), ['dynamic:k']);
});

test('上界与动态占比同值', () => {
  const a = leakAnalysis(refs(25, 1));
  assert.equal(a.total, 25);
  assert.equal(a.dynamicCount, 1);
  assert.equal(a.upperRate, 0.04);
  assert.equal(a.dynamicShare, 0.04);
});

test('正好一成不判超限，超过才判', () => {
  assert.equal(judgeLeak(leakAnalysis(refs(10, 1))).ok, true);
  const over = judgeLeak(leakAnalysis(refs(100, 11)));
  assert.equal(over.ok, false);
  assert.equal(over.verdict, 'fail');
});

test('可静态枚举的动态引用放宽阈值', () => {
  // 25 个引用里 2 个动态，其中 1 个来自常量权限表，静态检查能覆盖
  const a = leakAnalysis(refs(25, 2, 1), { resolvable: ['perm'] });
  assert.equal(a.resolvableDynamic, 1);
  assert.equal(a.resolvableShare, 0.5);
  const j = judgeLeak(a);
  assert.equal(j.ok, true);
  assert.equal(j.verdict, 'ok-relaxed');
  assert.ok(Math.abs(j.equivalentThreshold - 0.1 / (1 - 0.5)) < 1e-12);
});

test('无法枚举的动态引用不被放宽掩盖', () => {
  const j = judgeLeak(leakAnalysis(refs(10, 2)));
  assert.equal(j.ok, false);
  assert.equal(j.needsAudit, true);
});

test('全部动态引用可枚举时阈值封顶并提示人工过清单', () => {
  const j = judgeLeak(leakAnalysis(refs(10, 2, 2), { resolvable: ['perm'] }));
  assert.equal(j.ok, true);
  assert.equal(j.thresholdCapped, true);
  assert.equal(j.equivalentThreshold, 1);
  assert.equal(j.needsAudit, true);
});

test('空代码库不除零', () => {
  const j = judgeLeak(leakAnalysis([]));
  assert.equal(j.ok, true);
  assert.equal(j.verdict, 'empty');
  assert.equal(j.upperRate, 0);
});

test('同一份代码换输入顺序得到同样清单', () => {
  const a = { path: 'b.js', source: "import { X } from './c'\nconst y = components[k]\n" };
  const b = { path: 'a.js', source: "<Card /><Card />\n" };
  const one = scanReferences([a, b]);
  const two = scanReferences([b, a]);
  assert.deepEqual(one, two);
  assert.deepEqual(findWildcardExports([a, b]), findWildcardExports([b, a]));
  assert.equal(one.filter((r) => r.file === 'a.js' && r.name === 'Card').length, 2);
});

test('方案比较：默认按构建耗时排，可改成按漏检率排', () => {
  const plans = [
    { name: '全量导出+裁剪', buildMs: 900, leakRate: 0 },
    { name: '静态检查', buildMs: 1200, refs: refs(25, 1) },
  ];
  assert.deepEqual(comparePlans(plans).ranked.map((x) => x.name), ['全量导出+裁剪', '静态检查']);
  const byLeak = comparePlans(plans, { priority: ['leakRate', 'buildMs'] });
  assert.deepEqual(byLeak.ranked.map((x) => x.name), ['全量导出+裁剪', '静态检查']);
  assert.equal(byLeak.chosen, '全量导出+裁剪');
});

test('方案比较：高耗时的合格方案仍胜过不合格的低耗时方案', () => {
  const r = comparePlans([
    { name: '静态检查', buildMs: 800, refs: refs(10, 2) },
    { name: '全量导出+裁剪', buildMs: 5000, leakRate: 0.01 },
  ]);
  assert.equal(r.chosen, '全量导出+裁剪');
  assert.deepEqual(r.qualified, ['全量导出+裁剪']);
});

test('被支配的方案不进 Pareto 集', () => {
  const r = comparePlans([
    { name: '静态检查', buildMs: 1200, refs: refs(25, 1) },
    { name: '全量导出+裁剪', buildMs: 900, leakRate: 0.02 },
  ]);
  assert.equal(r.tradeoff, false);
  assert.deepEqual(r.pareto, ['全量导出+裁剪']);
  assert.equal(r.chosen, '全量导出+裁剪');
});

test('耗时与漏检率互不支配时标出取舍', () => {
  const r = comparePlans([
    { name: '静态检查', buildMs: 1200, leakRate: 0.01 },
    { name: '全量导出+裁剪', buildMs: 900, leakRate: 0.02 },
  ]);
  assert.equal(r.tradeoff, true);
  assert.deepEqual(r.pareto.sort(), ['全量导出+裁剪', '静态检查']);
  assert.equal(r.chosen, '全量导出+裁剪');
  assert.equal(comparePlans([
    { name: '静态检查', buildMs: 1200, leakRate: 0.01 },
    { name: '全量导出+裁剪', buildMs: 900, leakRate: 0.02 },
  ], { priority: ['leakRate', 'buildMs'] }).chosen, '静态检查');
});

test('方案名重复报错', () => {
  assert.throws(() => comparePlans([
    { name: 'x', buildMs: 1, leakRate: 0 },
    { name: 'x', buildMs: 2, leakRate: 0 },
  ]), /重复/);
});

test('方案输入校验', () => {
  assert.throws(() => comparePlans([]), TypeError);
  assert.throws(() => comparePlans([{ name: 'x', buildMs: -1, leakRate: 0 }]), RangeError);
  assert.throws(() => comparePlans([{ name: 'x', buildMs: 1 }]), TypeError);
  assert.throws(() => comparePlans([{ name: 'x', buildMs: 1, leakRate: 2 }]), RangeError);
  assert.throws(() => judgeLeak(leakAnalysis([]), { baseThreshold: 1.5 }), RangeError);
});
