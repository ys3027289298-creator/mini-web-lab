
// 代码高亮：分词、关键字、字符串、注释、转义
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

// 转义：渲染成 HTML 之前必须转义，否则代码里的尖括号会被当成标签
export function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// 渲染：按 token 类型加类名，文本一律先转义
export function render(tokens) {
  return tokens.map((t) => `<span class="tok-${t.type}">${escapeHtml(t.text)}</span>`).join('');
}

// 行号：行数太多时不显示行号，否则会挤掉代码宽度
export function showLineNumbers(lines, { max = 200 } = {}) {
  return lines <= max;
}
