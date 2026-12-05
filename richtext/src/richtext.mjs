
// 富文本：粘贴清洗、格式白名单、外链图转存、链接校验、纯文本转换
import { ALLOWED_TAGS, TAG_ATTRS } from './rules.mjs';

// 链接：只允许安全协议，否则一个 javascript 伪协议就能执行脚本
export function safeLink(href, { allow = ['http', 'https', 'mailto'] } = {}) {
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(String(href ?? '').trim());
  if (!m) return { ok: true, relative: true };
  const scheme = m[1].toLowerCase();
  return allow.includes(scheme) ? { ok: true, scheme } : { ok: false, scheme };
}

// 属性按白名单重建：不在 TAG_ATTRS 里的一律去掉，地址类还要过协议校验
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
// 取舍是清洗严则安全但可能误删有用的格式——这里选严，
// 因为漏放一个 javascript: 比丢一个居中对齐严重得多。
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

// 粘贴：剪贴板里富文本和纯文本两份并存，取了富文本就要把
// 它自带的样式剥掉只留结构；script 连内容一起删，不留文本残渣
export function fromPaste(html, opts) {
  const noScript = String(html ?? '').replace(/<script[\s\S]*?<\/script>/gi, '');
  return sanitize(noScript, opts).html;
}

// 服务端入口：和前端粘贴清洗走同一个 sanitize、同一份 rules。
// 只在提交按钮上限制是反例——接口公开，开发者工具改一下就能绕过，
// 所以入库前必须再洗一次，且规则不能各写一遍。
export function sanitizeIncoming(html, opts) {
  return sanitize(html, opts);
}

// 外链图：防盗链会让它加载失败留下破图。
// 判断依据是「这张图是否属于用户要表达的内容」——属于就必须让它能显示，
// 所以先找出所有站外地址，交给转存流程。
export function externalImages(html, ownHosts = []) {
  const srcs = [];
  const re = /<img\b[^>]*?\bsrc="([^"]+)"/gi;
  let m;
  while ((m = re.exec(String(html ?? '')))) {
    const src = m[1];
    if (/^https?:\/\//i.test(src) && !ownHosts.some((h) => src.includes(h))) srcs.push(src);
  }
  return srcs;
}

// 转存结果回填：uploaded 是 旧地址 -> 自己存储新地址 的映射，
// 没转存成功的保持原样，留给加载失败时的占位兜底
export function rehostImages(html, uploaded = {}) {
  return String(html ?? '').replace(
    /(<img\b[^>]*?\bsrc=")([^"]+)(")/gi,
    (m, pre, src, post) => (uploaded[src] ? pre + uploaded[src] + post : m),
  );
}

// 加载失败兜底：转存过的用新地址，外链能加载就先用，
// 被防盗链挡住的换成占位图，不留破图
export function resolveImage({ src, rehosted, loaded }, placeholder) {
  if (rehosted) return rehosted;
  if (loaded !== false) return src;
  return placeholder;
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
