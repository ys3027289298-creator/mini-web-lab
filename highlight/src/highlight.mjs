
// 代码高亮：分词、关键字、字符串、注释、转义与渲染。
//
// 转义统一到 ./escape.mjs 这一份实现：服务端渲染与客户端重渲染都导入它，
// 不再各自写一套规则。渲染的时机固定在「拼接之前」——每个 token 的文本
// 先进 escapeHtml，再拼进标签，代码里出现的 </script> 之类只会成为实体。

import {
  escapeHtml,
  unescapeHtml,
  escapeInvariant,
  renderAudit,
  compareRenderStrategies,
  countAngleBrackets,
  countEscapedAngleBrackets,
  countRawAngleBrackets,
} from './escape.mjs';

export {
  escapeHtml,
  unescapeHtml,
  escapeInvariant,
  renderAudit,
  compareRenderStrategies,
  countAngleBrackets,
  countEscapedAngleBrackets,
  countRawAngleBrackets,
};

export function tokenize(code, { keywords = [], commentPrefix = '//' } = {}) {
  const src = String(code ?? '');
  const out = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    // 字符串：一直读到同种引号，中间的转义要跳过
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1;
      while (j < src.length) {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === ch) { j++; break; }
        j++;
      }
      out.push({ type: 'string', text: src.slice(i, j) });
      i = j;
      continue;
    }
    // 注释：到行尾
    if (src.startsWith(commentPrefix, i)) {
      const nl = src.indexOf('\n', i);
      const end = nl < 0 ? src.length : nl;
      out.push({ type: 'comment', text: src.slice(i, end) });
      i = end;
      continue;
    }
    // 标识符：连续的字母数字下划线，再判断是不是关键字
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < src.length && /[A-Za-z0-9_$]/.test(src[j])) j++;
      const word = src.slice(i, j);
      out.push({ type: keywords.includes(word) ? 'keyword' : 'plain', text: word });
      i = j;
      continue;
    }
    out.push({ type: 'plain', text: ch });
    i++;
  }
  return out;
}

// 渲染：按 token 类型加类名。转义发生在模板拼接之前，且只走 escape.mjs。
export function render(tokens, { tag = 'span' } = {}) {
  return tokens
    .map((t) => `<${tag} class="tok-${t.type}">${escapeHtml(t.text)}</${tag}>`)
    .join('');
}

// 客户端重渲染与服务端渲染是同一个函数引用，不是“规则相同的两份实现”。
export const renderClient = render;
export const renderServer = render;

// 一次 tokenize + render，返回 HTML 与审计结果。
export function renderCode(code, opts = {}) {
  const tokens = tokenize(code, opts);
  const html = render(tokens, opts);
  return { html, tokens };
}

// 同一段代码渲染两次：断言输出逐字节相同。
export function renderTwice(code, opts = {}) {
  const first = renderCode(code, opts).html;
  const second = renderCode(code, opts).html;
  return { first, second, identical: first === second };
}

// 行号：行数太多时不显示行号，否则会挤掉代码宽度
export function showLineNumbers(lines, { max = 200 } = {}) {
  return lines <= max;
}

// 加行号：分隔符用制表符，宽度不固定也能按列剥离
export function withLineNumbers(code) {
  return String(code ?? '')
    .split('\n')
    .map((line, i) => `${i + 1}\t${line}`)
    .join('\n');
}

// 复制用的纯文本：从原始代码生成，不复用渲染后的 HTML。
// 行号按行剥离（每行开头的“数字 + 分隔符”），剥离后保留原有缩进。
export function stripLineNumbers(text) {
  return String(text ?? '')
    .split('\n')
    .map((line) => line.replace(/^\d+\t/, ''))
    .join('\n');
}

// 复制纯文本：输入是原始代码（或已加行号的代码），不经过 render。
// 带行号时按行剥离，留下的缩进逐字符不变。
export function copyText(code, { lineNumbers = false } = {}) {
  const source = String(code ?? '');
  return lineNumbers ? stripLineNumbers(source) : source;
}

// 兜底：只能拿到渲染后的 HTML 时，先按结构标签还原文本，再按行剥离行号。
// 但正常路径永远走 copyText，不把渲染结果当复制源。
export function copyFromRendered(html, { lineNumbers = false } = {}) {
  // 只剥 token 结构标签；正文里的 `a < b` 由转义后的 &lt; 还原，不会被当标签吞掉。
  const plain = unescapeHtml(String(html ?? '').replace(/<\/?[a-zA-Z][^>]*>/g, ''));
  return lineNumbers ? stripLineNumbers(plain) : plain;
}

// 长代码折叠：阈值由屏幕高度定出。默认超过两屏的部分收起。
// visibleLines = floor(viewportHeight / lineHeight) * screens
export function collapseByViewport(code, {
  viewportHeight = 800,
  lineHeight = 20,
  screens = 2,
  expanded = false,
} = {}) {
  const source = String(code ?? '');
  const lines = source.split('\n');
  const total = lines.length;
  const perScreen = lineHeight > 0 ? Math.floor(viewportHeight / lineHeight) : 0;
  const visibleLines = Math.max(1, perScreen * screens);
  const collapsible = total > visibleLines;
  const shown = expanded || !collapsible ? total : visibleLines;
  return {
    total,
    visibleLines,
    collapsible,
    collapsed: collapsible && !expanded,
    shown,
    hidden: total - shown,
    text: lines.slice(0, shown).join('\n'),
    omittedText: collapsible && !expanded ? lines.slice(shown).join('\n') : '',
  };
}
