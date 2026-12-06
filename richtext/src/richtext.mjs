
// 富文本：粘贴清洗、格式白名单、链接校验、纯文本转换。
//
// 粘贴清洗的目标是“只留结构”：样式里可能带外链资源（背景图、@import 字体），
// 资源被墙时浏览器会一直等，整块内容迟迟不出。所以 style/class/id/on* 全剥，
// 标签走白名单。剥的时候不能碰空白与换行——对代码来说缩进是语义的一部分，
// 因此清洗只删标签/属性，不对文本节点做任何 trim 或空白折叠。
// 保留缩进的规则由“代码格式的重要性”定出：缩进是语义，优先于压缩体积。

import { ALLOWED_TAGS, TAG_ATTRS, STYLE_ATTR_RE, EVENT_ATTR_RE } from './rules.mjs';

// 链接：只允许安全协议，否则一个 javascript 伪协议就能执行脚本。
// URL 解析前要剥掉所有空白与控制字符——`java\nscript:` 会被浏览器
// 当成 `javascript:` 执行，只 trim 首尾会让换行版本漏过去。
export function safeLink(href, { allow = ['http', 'https', 'mailto'] } = {}) {
  const normalized = String(href ?? '').replace(/[\u0000- \u007f-\u009f]/g, '');
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(normalized);
  if (!m) return { ok: true, relative: true };
  const scheme = m[1].toLowerCase();
  return allow.includes(scheme) ? { ok: true, scheme } : { ok: false, scheme };
}

// 属性按白名单重建；地址类还要过协议校验。
function cleanAttrs(tag, attrText) {
  const keep = TAG_ATTRS[tag] ?? [];
  let out = '';
  const re = /([a-zA-Z][a-zA-Z0-9-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g;
  let m;
  while ((m = re.exec(attrText ?? ''))) {
    const name = m[1].toLowerCase();
    const value = m[2] ?? m[3] ?? '';
    if (!keep.includes(name)) continue;
    if ((name === 'href' || name === 'src') && !safeLink(value).ok) continue;
    out += ` ${name}="${value}"`;
  }
  return out;
}

// 白名单清洗：只留结构标签，样式属性一律去掉。
// 文本节点原样保留（含换行与缩进），这是代码可读性的前提。
export function sanitize(html, { allow = ALLOWED_TAGS } = {}) {
  const removed = [];
  const out = String(html ?? '').replace(
    /<(\/?)([a-zA-Z0-9]+)((?:\s[^<>]*)?)\s*\/?>/g,
    (m, slash, tagRaw, attrText) => {
      const tag = tagRaw.toLowerCase();
      if (!allow.includes(tag)) {
        // 开标签和闭标签会各记一次，按标签名去重才能看出去了哪几种
        if (!removed.includes(tag)) removed.push(tag);
        return '';
      }
      if (slash) return `</${tag}>`;
      return `<${tag}${cleanAttrs(tag, attrText)}>`;
    },
  );
  return { html: out, removed };
}

// 粘贴：先连内容删脚本，再走白名单清洗。
// 剥样式的正则只匹配属性部分，不碰文本，换行与缩进不会被改动。
export function fromPaste(html, opts) {
  const noScript = String(html ?? '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '');
  let s = noScript;
  if (!opts?.keepStyles) {
    s = s.replace(STYLE_ATTR_RE, '').replace(EVENT_ATTR_RE, '');
  }
  return sanitize(s, opts).html;
}

// 服务端入口：和前端粘贴清洗走同一个 sanitize、同一份 rules。
// 只在提交按钮上限制是反例——接口公开，开发者工具改一下就能绕过。
export function sanitizeIncoming(html, opts) {
  return sanitize(html, opts);
}

// 缩进保真度核算：只看文本节点。清洗删除的只是标签与属性，
// 所以把两边标签都去掉后，文本（含换行与行首空白）必须逐字符一致。
export function textPayload(html) {
  // 只剥真正的标签：`<` 后面必须跟字母或 /，否则那是正文里的比较符号。
  return String(html ?? '').replace(/<\/?[a-zA-Z][^>]*>/g, '');
}

export function indentProfile(html) {
  const lines = textPayload(html).split('\n');
  const prefixes = lines
    .filter((l) => l.trim() !== '')
    .map((l) => (/^[ \t]*/.exec(l) || [''])[0]);
  return { nonEmptyLines: prefixes.length, prefixes };
}

export function preserveIndent(source, cleaned) {
  const a = textPayload(source);
  const b = textPayload(cleaned);
  const sameText = a === b;
  const pa = indentProfile(source);
  const pb = indentProfile(cleaned);
  const sameIndent = pa.prefixes.every((p, i) => p === pb.prefixes[i]);
  return { same: sameText && sameIndent && pa.nonEmptyLines === pb.nonEmptyLines, textIdentical: sameText, before: pa, after: pb };
}

// 外链资源：粘贴内容里指向站外的地址一律视作隐患，资源被墙会拖住渲染。
// 判断依据是“地址是否属于用户表达的内容”——样式里的资源不属于，结构里的链接属于。
export function externalResources(html, ownHosts = []) {
  const found = [];
  const urlRe = /(?:src|href)\s*=\s*"([^"]+)"|url\(\s*['"]?([^'"]+)['"]?\s*\)|@import\s+(?:url\()?['"]([^'"]+)['"]/gi;
  let m;
  while ((m = urlRe.exec(String(html ?? '')))) {
    const src = m[1] ?? m[2] ?? m[3] ?? '';
    if (/^https?:\/\//i.test(src) && !ownHosts.some((h) => src.includes(h))) found.push(src);
  }
  return found;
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
