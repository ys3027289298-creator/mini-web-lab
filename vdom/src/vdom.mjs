
// 虚拟节点与最小差异：同层比较、key 复用、文本节点
export const h = (tag, props = {}, children = []) => ({ tag, props, children, key: props.key });
export const text = (value) => ({ tag: '#text', value });

export function diff(a, b) {
  if (!a && !b) return null;
  if (!a) return { op: 'create', node: b };
  if (!b) return { op: 'remove' };
  if (a.tag !== b.tag) return { op: 'replace', node: b };
  if (a.tag === '#text') {
    return a.value === b.value ? null : { op: 'text', value: b.value };
  }
  const ops = [];
  if (a.key !== b.key) ops.push({ op: 'remount' });
  const props = diffProps(a.props, b.props);
  if (props.length) ops.push({ op: 'props', changes: props });
  const kids = diffChildren(a.children, b.children);
  if (kids.length) ops.push({ op: 'children', list: kids });
  return ops.length ? { op: 'patch', ops } : null;
}

function diffProps(a = {}, b = {}) {
  const out = [];
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (a[k] !== b[k] && k !== 'key') out.push({ k, from: a[k], to: b[k] });
  }
  return out;
}

function diffChildren(a = [], b = []) {
  const out = [];
  const byKey = new Map(a.filter((x) => x.key != null).map((x) => [x.key, x]));
  const used = new Set();
  b.forEach((nb, i) => {
    const prev = nb.key != null ? byKey.get(nb.key) : a[i];
    if (prev && nb.key != null) used.add(nb.key);
    const d = diff(prev, nb);
    if (d) out.push({ index: i, patch: d });
  });
  a.forEach((na, i) => {
    const stillUsed = na.key != null && used.has(na.key);
    if (!stillUsed && byKey.has(na.key)) out.push({ index: i, patch: { op: 'remove' } });
  });
  return out;
}

export function render(node) {
  if (node.tag === '#text') return String(node.value);
  const attrs = Object.entries(node.props || {})
    .filter(([k]) => k !== 'key')
    .map(([k, v]) => ` ${k}="${String(v)}"`).join('');
  const kids = (node.children || []).map(render).join('');
  return `<${node.tag}${attrs}>${kids}</${node.tag}>`;
}
