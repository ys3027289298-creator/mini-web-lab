
// 拖拽排序：目标位置计算、跨列移动、占位、边界
export function targetIndex(items, from, to, { mode = 'insert' } = {}) {
  if (from === to) return { index: from, changed: false };
  if (to < 0 || to >= items.length) return { index: from, changed: false, reason: 'out_of_range' };
  const list = [...items];
  const [moved] = list.splice(from, 1);
  // 插入模式下目标位置的语义是「插到那一项之前」，移除之后索引可能左移
  const idx = mode === 'insert' ? (to > from ? to - 1 : to) : to;
  list.splice(idx, 0, moved);
  return { index: idx, changed: true };
}

// 跨列：源列扣减、目标列插入，两边的顺序都要保持
export function moveAcross(source, target, from, to) {
  if (from < 0 || from >= source.length) return { ok: false, reason: 'bad_source' };
  const s = [...source];
  const t = [...target];
  const [moved] = s.splice(from, 1);
  t.splice(Math.max(0, Math.min(to, t.length)), 0, moved);
  return { ok: true, source: s, target: t };
}

// 占位：拖动过程中要在目标位置留一个空位，否则列表会跳
export function placeholder(items, index, size) {
  const out = [...items];
  out.splice(Math.max(0, Math.min(index, out.length)), 0, { placeholder: true, size });
  return out;
}

// 边界：拖到列表头尾之外要夹住，不能产生越界索引
export function clampIndex(index, length) {
  if (!(length > 0)) return 0;
  return Math.max(0, Math.min(index, length - 1));
}
