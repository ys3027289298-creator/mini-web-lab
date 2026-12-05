
// 富文本：粘贴清洗、格式白名单、链接校验、纯文本转换
export function sanitize(html, { allow = ['p', 'b', 'i', 'a', 'ul', 'li'] } = {}) {
  let removed = [];
  const out = String(html ?? '').replace(/<\/?([a-zA-Z0-9]+)[^>]*>/g, (m, tagRaw) => {
    const tag = tagRaw.toLowerCase();
    if (allow.includes(tag)) return m;
    // 开标签和闭标签会各记一次，按标签名去重才能看出去了哪几种
    if (!removed.includes(tag)) removed.push(tag);
    return '';
  });
  return { html: out, removed };
}

// 粘贴：从别处粘进来会带一堆样式，要只留结构
export function fromPaste(html, { keepStyles = false } = {}) {
  let s = String(html ?? '');
  if (!keepStyles) {
    s = s.replace(/\s(style|class|id)="[^"]*"/gi, '');
  }
  s = s.replace(/<script[\s\S]*?<\/script>/gi, '');
  s = s.replace(/ on\w+="[^"]*"/gi, '');
  return s;
}

// 链接：只允许安全协议，否则一个 javascript 伪协议就能执行脚本
export function safeLink(href, { allow = ['http', 'https', 'mailto'] } = {}) {
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(String(href ?? '').trim());
  if (!m) return { ok: true, relative: true };
  const scheme = m[1].toLowerCase();
  return allow.includes(scheme) ? { ok: true, scheme } : { ok: false, scheme };
}

// 转纯文本：用于摘要与搜索索引，块级元素要换成换行
export function toText(html) {
  return String(html ?? '')
    .replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}
