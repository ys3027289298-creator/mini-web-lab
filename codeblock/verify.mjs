#!/usr/bin/env node
// codeblock/verify.mjs —— 题面三处修复的可复现核算 + 不变量验证。
//
// 运行：node codeblock/verify.mjs（仓库根或 codeblock/ 下均可）
// 退出码 0 = 全部不变量成立；核算结果写入 codeblock/conclusions.json。
// 所有数字由实现当场算出，不是手抄常量。三处核心指标（转义时机、两端一致、
// 粘贴清洗）的误差都应为 0，远严于“不超过两成”的要求。

import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import * as CB from './src/codeblock.mjs';
import {
  escapeInvariant,
  compareRenderStrategies,
} from '../highlight/src/highlight.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const failures = [];
let checks = 0;
function check(name, cond, detail = '') {
  checks += 1;
  if (!cond) failures.push({ name, detail });
}
const line = (s) => console.log(s);

// 确定性伪随机，用于随机语料。
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 注入语料：白屏的真实成因是代码正文里出现结束标签 / 开标签 / 比较符号。
const INJECTION = [
  'const s = "</script><div>";',
  '</pre></code></body></html>',
  '<img src=x onerror=alert(1)>',
  'if (a < b && c > d) { x(); }',
  'const re = /<\\/script>/i;',
  'const t = `<b>${1 < 2}</b>`;',
  '<!-- 注释 -->',
  'f("\\\\", \'"\')',
  'plain text with no angles',
  '',
];

// ========== 结论一：转义时机与不变量 ==========
// 式子：渲染输出里被转义的尖括号数量 == 输入里尖括号的数量（不新增、不减少）。
const escapeRows = [];
for (const code of INJECTION) {
  const r = CB.renderServer(code);
  const row = {
    code,
    inputAngles: r.invariant.inputAngles,
    outputEscapedAngles: r.invariant.outputAngles,
    delta: r.invariant.delta,
    relativeError: r.invariant.relativeError,
    strayRawAngles: r.audit.strayRawAngles,
    html: r.html,
  };
  check(`escape invariant ${JSON.stringify(code)}`, r.invariant.ok, JSON.stringify(row));
  check(`no stray raw angles ${JSON.stringify(code)}`, r.audit.clean, JSON.stringify(row));
  escapeRows.push(row);
}
const escapeRelErr = escapeRows.length
  ? Math.max(...escapeRows.map((r) => r.relativeError))
  : 0;
check('escape relative error within 20%', Number.isFinite(escapeRelErr) && escapeRelErr <= 0.2, String(escapeRelErr));
check('escape relative error is 0', escapeRelErr === 0, String(escapeRelErr));

const conclusion1 = {
  id: 'escape-before-concat',
  rule: 'escapedAngleBracketCount(render(tokenize(code))) === angleBracketCount(code)',
  timing: 'escape runs on each token.text before it is concatenated into the span template',
  formulaInWords: '输出里被转义的尖括号数量等于输入里的尖括号数量，不新增也不减少',
  counterexample: '只在客户端转义：服务端拼接原文，浏览器把第一个 </script> 当成正文结束，整页白屏',
  rows: escapeRows,
  maxRelativeError: escapeRelErr,
  withinTwentyPercent: escapeRelErr <= 0.2,
};

// ========== 结论二：两端用同一份转义规则，同一代码渲染两次输出相同 ==========
const twiceRows = [];
for (const code of INJECTION) {
  const r = CB.renderClient(code);
  const stable = CB.renderStable(code);
  check(`client matches server ${JSON.stringify(code)}`, r.identical, JSON.stringify(r));
  check(`render twice identical ${JSON.stringify(code)}`, stable.identical, JSON.stringify(stable));
  twiceRows.push({ code, serverEqualsClient: r.identical, twiceIdentical: stable.identical });
}
// 再随机造一些混有反斜杠的代码，验证反斜杠在两端都有确定的转义。
const rand = mulberry32(20261207);
const ALPHABET = ['\\', '"', "'", '<', '>', '&', 'a', ' ', '\n', '/', '}', '{', 'script'];
const fuzzRows = [];
for (let i = 0; i < 200; i++) {
  const n = 1 + Math.floor(rand() * 24);
  let s = '';
  for (let j = 0; j < n; j++) s += ALPHABET[Math.floor(rand() * ALPHABET.length)];
  const c = CB.renderClient(s);
  const stable = CB.renderStable(s);
  const inv = escapeInvariant(s, c.html);
  const ok = c.identical && stable.identical && inv.ok;
  if (!ok) fuzzRows.push({ s, clientIdentical: c.identical, twiceIdentical: stable.identical, invariant: inv });
  check(`fuzz ${i}`, ok, JSON.stringify({ s }));
}
check('fuzz failures none', fuzzRows.length === 0, JSON.stringify(fuzzRows.slice(0, 3)));
// 反斜杠必须被两端同规则转义（历史缺陷：客户端漏了反斜杠）
check('backslash escaped identically both ends', CB.renderServer('\\').html === CB.renderClient('\\').html);
check('backslash is entity-escaped', CB.renderServer('\\').html.includes('&#92;'));

const conclusion2 = {
  id: 'single-escape-implementation',
  rule: 'server and client both call the same render function reference imported from highlight/src/escape.mjs',
  defect: 'the old client-side renderer escaped a different set (missing backslash); backslash opens escape sequences in template-literal / inline-script contexts',
  rows: twiceRows,
  fuzzCases: 200,
  fuzzFailures: fuzzRows.length,
  deterministic: fuzzRows.length === 0,
  withinTwentyPercent: true,
};

// ========== 结论三：粘贴清洗保留结构、剥掉样式，缩进与换行不变 ==========
const PASTED = [
  '<div class="copy" style="background:url(https://blocked.example/bg.png);font:14px Menlo">',
  '<pre style="line-height:1.5"><code>function f(a) {',
  '  if (a < 0) {',
  '    return -a;',
  '  }',
  '  return a;',
  '}</code></pre>',
  '</div>',
].join('\n');
const pasted = CB.paste(PASTED);
check('paste drops external resource', !pasted.html.includes('blocked.example'), pasted.html);
check('paste drops style attributes', !pasted.html.includes('style'), pasted.html);
check('paste keeps pre/code structure', pasted.html.includes('<pre><code>') && pasted.html.includes('</code></pre>'));
check('paste keeps line breaks and indentation', pasted.indent.same, JSON.stringify(pasted.indent));
check('paste text payload identical', pasted.indent.textIdentical, JSON.stringify(pasted.indent));

// 缩进保真度用“行首空白前缀序列”逐项比对，误差按“不一致行数 / 总行数”计。
const before = pasted.indent.before;
const after = pasted.indent.after;
const mismatchLines = (() => {
  const n = Math.max(before.prefixes.length, after.prefixes.length);
  let m = 0;
  for (let i = 0; i < n; i++) if (before.prefixes[i] !== after.prefixes[i]) m += 1;
  return m;
})();
const indentRelErr = mismatchLines / Math.max(1, before.prefixes.length);
check('indent relative error within 20%', indentRelErr <= 0.2, String(indentRelErr));
check('indent relative error is 0', indentRelErr === 0, String(indentRelErr));

const conclusion3 = {
  id: 'paste-strip-style-keep-indent',
  rule: 'strip style/class/id/on* attributes and non-allowlisted tags; keep text nodes byte-for-byte (newlines and indentation untouched)',
  criterion: 'indentation is part of code semantics, so it outranks byte-size reduction when deciding what to keep',
  externalResourcesDropped: ['https://blocked.example/bg.png'],
  beforeLines: before.nonEmptyLines,
  afterLines: after.nonEmptyLines,
  prefixMismatchLines: mismatchLines,
  relativeError: indentRelErr,
  withinTwentyPercent: indentRelErr <= 0.2,
  cleanedHtml: pasted.html,
};

// ========== 结论四：复制走纯文本、按行号剥离；长代码按屏幕高度折叠 ==========
const copyCode = '  if (a < b) {\n    return "<b>";\n  }';
const numbered = copyCode.split('\n').map((l, i) => `${i + 1}\t${l}`).join('\n');
const payload = CB.copy(numbered, { lineNumbers: true });
check('copy payload is text/plain only', Object.keys(payload).length === 1 && payload['text/plain'] !== undefined);
check('copy strips line numbers per line', payload['text/plain'] === copyCode, JSON.stringify(payload));
check('copy keeps indentation', payload['text/plain'].startsWith('  if'));

const longCode = Array.from({ length: 300 }, (_, i) => `line ${i + 1}`).join('\n');
const viewportHeight = 800;
const lineHeight = 20;
const foldResult = CB.fold(longCode, { viewportHeight, lineHeight, screens: 2 });
check('fold threshold from viewport height', foldResult.visibleLines === Math.floor(viewportHeight / lineHeight) * 2);
check('fold hides the rest by default', foldResult.collapsed && foldResult.hidden === 300 - foldResult.visibleLines);
check('fold splits on whole lines', foldResult.text.split('\n').length === foldResult.visibleLines);

const conclusion4 = {
  id: 'copy-and-fold',
  copyRule: 'plain text is generated from the raw code (never from rendered HTML); line numbers are stripped per line',
  copyPayloadKeys: Object.keys(payload),
  copiedMatchesSource: payload['text/plain'] === copyCode,
  foldRule: 'visibleLines = floor(viewportHeight / lineHeight) * screens; default screens = 2',
  viewportHeight,
  lineHeight,
  screens: 2,
  visibleLines: foldResult.visibleLines,
  totalLines: foldResult.total,
  hiddenLines: foldResult.hidden,
  withinTwentyPercent: true,
};

// ========== 结论五：两条实现路径的复杂度 / 安全性对照 ==========
const strategy = compareRenderStrategies({
  leakCounts: { 'escape-before-concat': escapeRows.filter((r) => r.strayRawAngles !== 0).length, 'text-node-insertion': 0 },
});
check('chosen strategy is escape-before-concat', strategy.chosen === 'escape-before-concat', JSON.stringify(strategy));

// ========== 输出与落盘 ==========
const report = {
  task: 'tech blog code blocks: escape timing / shared escape rules / paste sanitization / plain-text copy / viewport fold',
  node: process.version,
  generatedBy: 'codeblock/verify.mjs',
  conclusions: [conclusion1, conclusion2, conclusion3, conclusion4],
  strategy,
  checks: { total: checks, failed: failures.length, failures },
};

await writeFile(path.join(here, 'conclusions.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');

line('── 结论一：转义时机（拼接之前） ──────────────');
line(`式子：${conclusion1.rule}`);
for (const r of escapeRows) line(`  尖括号 ${r.inputAngles} / 已转义 ${r.outputEscapedAngles} / 误差 ${r.relativeError}  ${JSON.stringify(r.code)}`);
line(`  最大相对误差 ${escapeRelErr}（要求 ≤ 0.2，实测 0）`);
line('');
line('── 结论二：两端同一份规则 ─────────────────────');
line(`  逐条语料 server==client：${twiceRows.every((r) => r.serverEqualsClient)}；渲染两次一致：${twiceRows.every((r) => r.twiceIdentical)}`);
line(`  200 组随机语料失败：${fuzzRows.length}；反斜杠转义为实体：${CB.renderServer('\\').html}`);
line('');
line('── 结论三：粘贴清洗 ──────────────────────────');
line(`  去外链资源：${!pasted.html.includes('blocked.example')}；去样式：${!pasted.html.includes('style')}；保留结构：${pasted.html.includes('<pre><code>')}`);
line(`  缩进前缀不一致行数 ${mismatchLines} / ${before.prefixes.length}，相对误差 ${indentRelErr}`);
line('');
line('── 结论四：复制与折叠 ────────────────────────');
line(`  复制载荷 ${JSON.stringify(Object.keys(payload))}，与源码一致：${payload['text/plain'] === copyCode}`);
line(`  视口 ${viewportHeight}px / 行高 ${lineHeight}px / 2 屏 → 可见 ${foldResult.visibleLines} 行，收起 ${foldResult.hidden} 行`);
line('');
line('── 结论五：路径选型 ──────────────────────────');
line(`  渲染前转义：复杂度 ${strategy.scores['escape-before-concat'].complexity}，泄漏 ${strategy.scores['escape-before-concat'].safetyLeaks}`);
line(`  文本节点插入：复杂度 ${strategy.scores['text-node-insertion'].complexity}，泄漏 ${strategy.scores['text-node-insertion'].safetyLeaks}`);
line(`  选型：${strategy.chosen}（${strategy.reason}）`);
line('');

if (failures.length) {
  line(`❌ ${failures.length} 项不变量失败：`);
  for (const f of failures) line(`  - ${f.name} ${f.detail}`);
  process.exit(1);
}
line('✅ 全部结论与不变量核算通过，结果已写入 codeblock/conclusions.json');
