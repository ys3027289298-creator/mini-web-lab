import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  escapeHtml,
  unescapeHtml,
  escapeInvariant,
  renderAudit,
  renderCode,
  renderTwice,
  renderServer,
  renderClient,
  tokenize,
  render,
  compareRenderStrategies,
} from '../src/highlight.mjs';

// 注入语料：都是“代码正文里出现 HTML 片段”的真实形状。
const CORPUS = [
  'const s = "</script><b>x</b>";',
  '<div onclick="alert(1)">',
  'if (a < b && c > d) { x(); }',
  'const re = /<\\/script>/i;',
  'const t = `<b>${1 < 2}</b>`;',
  '<!-- 注释 -->',
  'a &lt; b',
  'f("\\\\", \'"\')',
  '',
  'plain text no angles',
  '<img src=x onerror=alert(1)>',
  'for (let i = 0; i < n; i++) {}',
];

test('转义尖括号', () => {
  assert.equal(escapeHtml('<a>'), '&lt;a&gt;');
});
test('转义与号', () => {
  assert.equal(escapeHtml('a&b'), 'a&amp;b');
});
test('转义引号与反斜杠（两端共用同一规则）', () => {
  assert.equal(escapeHtml('"'), '&quot;');
  assert.equal(escapeHtml("'"), '&#39;');
  assert.equal(escapeHtml('\\'), '&#92;');
});
test('已转义的内容不会被二次解释：&lt; 变成 &amp;lt;', () => {
  assert.equal(escapeHtml('&lt;'), '&amp;lt;');
});
test('反转义可还原转义结果', () => {
  const raw = '<a href="x">a&b \\ \'</a>';
  const esc = escapeHtml(raw);
  assert.equal(unescapeHtml(esc), raw);
});
test('不变量：每个语料输出转义尖括号数等于输入尖括号数', () => {
  for (const code of CORPUS) {
    const { html } = renderCode(code);
    const inv = escapeInvariant(code, html);
    assert.equal(inv.ok, true, `${JSON.stringify(code)} -> ${JSON.stringify(inv)}`);
    assert.equal(inv.relativeError, 0);
  }
});
test('不变量：输出里没有裸露的内容尖括号，只剩结构标签', () => {
  for (const code of CORPUS) {
    const { html, tokens } = renderCode(code);
    // 每个 token 一个 <span …></span>：4 个结构尖括号
    const audit = renderAudit(code, html, tokens.length * 4);
    assert.equal(audit.clean, true, `${JSON.stringify(code)} -> ${JSON.stringify(audit)}`);
    assert.equal(audit.strayRawAngles, 0);
  }
});
test('结束标签被转义后不会提前闭合正文容器', () => {
  const code = 'const s = "</script></pre>";';
  const html = renderCode(code).html;
  assert.ok(!html.includes('</script>'));
  assert.ok(html.includes('&lt;/script&gt;'));
});
test('同一段代码渲染两次输出逐字节相同', () => {
  for (const code of CORPUS) {
    const { first, second, identical } = renderTwice(code);
    assert.equal(identical, true, JSON.stringify(code));
    assert.equal(first, second);
  }
});
test('服务端与客户端是同一个函数引用', () => {
  assert.equal(renderServer, renderClient);
  assert.equal(renderServer, render);
});
test('两端渲染同一输入结果一致（不只是同一函数引用）', () => {
  for (const code of CORPUS) {
    assert.equal(renderServer(tokenize(code)), renderClient(tokenize(code)));
  }
});
test('转义发生在拼接之前：token 文本里不存在未转义的 <', () => {
  const code = '</script><b>';
  const tokens = tokenize(code);
  // 原始 token 保留原文（转义只在渲染时做）
  assert.equal(tokens.map((t) => t.text).join(''), code);
  const html = render(tokens);
  assert.ok(!html.includes('</script>'));
});
test('只在客户端转义的反例：服务端原样拼接会留下可被浏览器吞掉的结束标签', () => {
  // 模拟“服务端没转义”的旧做法：直接拼接 token 原文。
  // 字符串 token 的原文里带着完整的结束标签，拼接后浏览器会提前闭合正文容器。
  const code = 'const s = "</script><p>";';
  const raw = tokenize(code).map((t) => `<span class="tok-${t.type}">${t.text}</span>`).join('');
  assert.ok(raw.includes('</script><p>'), '未转义的输出会提前结束正文容器');
  // 正确做法
  assert.ok(!renderCode(code).html.includes('</script>'));
});
test('渲染后转义的反例：已转义的内容再被拼接会被二次转义，尖括号数量翻倍', () => {
  // “转义之后才拼”若把结构标签也一起转义，页面会显示标签文本而不是渲染
  const once = escapeHtml('<b>');
  const doubled = escapeHtml(once);
  assert.equal(doubled, '&amp;lt;b&amp;gt;'); // 已经不是可逆的原始内容
  assert.ok(escapeInvariant('<b>', once).ok);
});
test('两条路径按复杂度与安全性选型', () => {
  const cmp = compareRenderStrategies();
  assert.deepEqual(cmp.scores['escape-before-concat'], { complexity: 1, safetyLeaks: 0 });
  assert.deepEqual(cmp.scores['text-node-insertion'], { complexity: 4, safetyLeaks: 0 });
  assert.equal(cmp.chosen, 'escape-before-concat');
});
test('文本节点路径只在泄漏更少时才被选中', () => {
  const cmp = compareRenderStrategies({ leakCounts: { 'escape-before-concat': 1, 'text-node-insertion': 0 } });
  assert.equal(cmp.chosen, 'text-node-insertion');
});

test('随机语料 500 组：不变量成立且无裸尖括号泄漏', () => {
  // 线性同余，确定性；字母表覆盖所有会触发转义与分词边界的字符
  let seed = 20261207;
  const next = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const ALPHABET = ['<', '>', '&', '"', "'", '\\', '`', '/', 's', 'c', 'r', 'i', 'p', 't',
    '\n', '\t', ' ', '{', '}', '(', ')', '=', '%', '!', '-', '?', '$'];
  for (let k = 0; k < 500; k++) {
    let s = '';
    const len = 1 + Math.floor(next() * 40);
    for (let j = 0; j < len; j++) s += ALPHABET[Math.floor(next() * ALPHABET.length)];
    const tokens = tokenize(s);
    const html = render(tokens);
    const inv = escapeInvariant(s, html);
    const audit = renderAudit(s, html, tokens.length * 4);
    assert.equal(inv.ok, true, JSON.stringify({ s, inv }));
    assert.equal(audit.clean, true, JSON.stringify({ s, audit }));
  }
});
