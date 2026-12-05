
// 剪贴板：写权限、降级、富文本、粘贴清洗
export function canWrite(perm) {
  return perm === 'granted' || perm === 'prompt';
}

// 降级：没有异步接口时用选中复制，必须同步触发
export function fallbackCopy(doc, text) {
  if (!doc?.execCommand) return { ok: false, reason: 'no_fallback' };
  const ok = doc.execCommand('copy', false, text);
  return ok ? { ok: true } : { ok: false, reason: 'failed' };
}

// 富文本：同时给纯文本兜底，目标不支持 html 就用 text
export function payload({ html, text }) {
  if (!html && !text) return null;
  const out = {};
  if (text) out['text/plain'] = text;
  if (html) out['text/html'] = html;
  return out;
}

// 粘贴清洗：从网页粘过来的内容带样式和脚本，要剥掉
export function sanitizePasted(html) {
  return String(html ?? '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/\son\w+="[^"]*"/gi, '')
    .replace(/\son\w+='[^']*'/gi, '')
    .replace(/\sstyle="[^"]*"/gi, '');
}

// 截断：超长文本进剪贴板没意义，按字符截到上限
export function truncate(text, max = 10000) {
  const s = String(text ?? '');
  return s.length <= max ? s : s.slice(0, max);
}
