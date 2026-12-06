
// 标签：去重、上限、可关闭、颜色分配
export function add(tags, tag, { max = 20 } = {}) {
  if (tags.some((t) => t.text === tag.text)) return { ok: false, reason: "exists", tags };
  if (tags.length >= max) return { ok: false, reason: "full", tags };
  return { ok: true, tags: [...tags, tag] };
}

export function remove(tags, text) {
  const next = tags.filter((t) => t.text !== text);
  return { ok: next.length !== tags.length, tags: next };
}

// 颜色：同一个标签每次渲染要给同一个颜色，不能随机
export function color(text, palette) {
  const list = palette ?? ["blue", "green", "orange", "purple", "red"];
  let h = 0;
  for (const c of String(text)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return list[h % list.length];
}

// 溢出：超出显示上限时收成加 N
export function overflow(tags, visible) {
  if (tags.length <= visible) return { shown: tags, rest: 0 };
  return { shown: tags.slice(0, visible), rest: tags.length - visible };
}
