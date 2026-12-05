
// SEO：meta 拼装、canonical、结构化数据、去重
export function buildMeta(page) {
  const tags = [];
  if (page.title) tags.push(`<title>${esc(page.title)}</title>`);
  if (page.description) tags.push(`<meta name="description" content="${esc(page.description)}">`);
  if (page.canonical) tags.push(`<link rel="canonical" href="${esc(page.canonical)}">`);
  if (page.noindex) tags.push('<meta name="robots" content="noindex">');
  return tags.join('\n');
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

// 标题长度：超出会被搜索引擎截断，截断点由像素宽度而不是字符数决定
export function titleTooLong(title, { maxPx = 600, wideCharPx = 14, narrowCharPx = 7 } = {}) {
  let px = 0;
  for (const ch of String(title)) px += /[\u4e00-\u9fff]/.test(ch) ? wideCharPx : narrowCharPx;
  return { px, tooLong: px > maxPx };
}

// canonical 去重：带参数的 URL 要归一到无参数
export function canonicalOf(url, { keep = [] } = {}) {
  try {
    const u = new URL(url);
    const dropped = [...u.searchParams.keys()].filter((k) => !keep.includes(k));
    for (const k of dropped) u.searchParams.delete(k);
    u.hash = '';
    return { url: u.toString(), dropped };
  } catch { return { url: null, dropped: [] }; }
}

// 结构化数据：JSON-LD，必填字段缺失就拒绝
export function jsonLd(type, data, required = []) {
  const missing = required.filter((k) => data?.[k] === undefined);
  if (missing.length) return { ok: false, missing };
  return { ok: true, value: JSON.stringify({ '@context': 'https://schema.org', '@type': type, ...data }) };
}
