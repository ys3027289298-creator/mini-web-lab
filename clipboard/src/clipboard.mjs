
// 剪贴板：写权限、降级、富文本、粘贴清洗、纯文本复制。
//
// 复制按钮拿到的必须是纯文本：不能复用渲染后的内容（那里面带高亮标签），
// 也不能把 HTML 塞给只认 text 的目标。纯文本由原始代码生成；若手上只有
// 加了行号的文本，按行剥离“数字 + 分隔符”，不按字符串截断。

export function canWrite(perm) {
  return perm === 'granted' || perm === 'prompt';
}

// 降级：没有异步接口时用选中复制，必须同步触发
export function fallbackCopy(doc, text) {
  if (!doc?.execCommand) return { ok: false, reason: 'no_fallback' };
  const ok = doc.execCommand('copy', false, text);
  return ok ? { ok: true } : { ok: false, reason: 'failed' };
}

// 富文本：同时给纯文本兜底，目标不支持 html 就用 text。
// 代码块场景只给 text/plain——富文本副本会把高亮标签一起带走。
export function payload({ html, text }) {
  if (!html && !text) return null;
  const out = {};
  if (text) out['text/plain'] = text;
  if (html) out['text/html'] = html;
  return out;
}

// 粘贴清洗：从网页粘过来的内容带样式和脚本，要剥掉（规则与 richtext 同源）
export function sanitizePasted(html) {
  return String(html ?? '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/\son\w+="[^"]*"/gi, '')
    .replace(/\son\w+='[^']*'/gi, '')
    .replace(/\sstyle="[^"]*"/gi, '');
}

// 行号剥离：行首的“数字 + 分隔符”整行去掉，缩进保持原样。
// 只认行首，代码正文里的数字不会被误伤。
export function stripLineNumbers(text) {
  return String(text ?? '')
    .split('\n')
    .map((line) => line.replace(/^\d+(?:\t|: ?|\. |、)/, ''))
    .join('\n');
}

// 纯文本复制：来源是原始代码，不碰渲染结果。
export function plainCopy(code, { lineNumbers = false } = {}) {
  const source = String(code ?? '');
  return lineNumbers ? stripLineNumbers(source) : source;
}

// 拒绝富文本复制：代码块不允许把带标签的内容写进剪贴板。
export function codePayload(code, { lineNumbers = false } = {}) {
  const text = plainCopy(code, { lineNumbers });
  return text ? { 'text/plain': text } : null;
}

// 截断：超长文本进剪贴板没意义，按行截到上限更符合粘贴预期的语义。
export function truncate(text, max = 10000) {
  const s = String(text ?? '');
  return s.length <= max ? s : s.slice(0, max);
}

// 按行截断：不切断行中间，保留完整缩进块。
export function truncateLines(text, maxLines = 500) {
  const lines = String(text ?? '').split('\n');
  return lines.length <= maxLines ? lines.join('\n') : lines.slice(0, maxLines).join('\n');
}
