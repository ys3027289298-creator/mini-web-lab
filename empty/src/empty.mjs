
// 空状态：原因分类、行动建议、首次与清空的区别
export function reason(ctx) {
  if (ctx.error) return 'error';
  if (ctx.hasFilter && ctx.totalAll > 0) return 'filtered';
  if (ctx.hasFilter) return 'no_match';
  if (ctx.firstVisit) return 'first';
  return 'empty';
}

// 提示：不同原因给不同的下一步，清空筛选和去创建是两件事
export function action(kind) {
  const table = {
    error: { text: '重试', kind: 'retry' },
    filtered: { text: '清除筛选', kind: 'clear' },
    no_match: { text: '换个关键词', kind: 'edit' },
    first: { text: '创建第一个', kind: 'create' },
    empty: { text: '刷新', kind: 'refresh' },
  };
  return table[kind] ?? table.empty;
}

// 判定：总量为零时不该提示「清除筛选」，因为清了也没有
export function canClear(ctx) {
  return !!(ctx.hasFilter && ctx.totalAll > 0);
}

// 文案长度：空状态文案太长会被截断，要控制在两行以内
export function fits(text, { width = 320, perChar = 14, maxLines = 2 } = {}) {
  const perLine = Math.floor(width / perChar);
  const lines = Math.ceil(String(text ?? '').length / perLine);
  return { lines, ok: lines <= maxLines };
}
