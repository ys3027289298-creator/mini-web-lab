
// 对话框：打开条件、焦点、关闭、堆叠
export function open(state, id) {
  if (state.some((s) => s.id === id)) return { stack: state, dup: true };
  return { stack: [...state, { id, at: state.length }], dup: false };
}

// 关闭：只能关最上面那层，关下面的会把焦点弄乱
export function close(state, id) {
  const top = state[state.length - 1];
  if (!top || top.id !== id) return { ok: false, reason: "not_top" };
  return { ok: true, stack: state.slice(0, -1) };
}

// 焦点：打开时移进对话框，关闭时移回触发点
export function focus(stack, triggerId) {
  if (stack.length) return { at: "dialog" };
  return { at: triggerId ?? null };
}

// 遮罩：只有最上层显示遮罩，下层的不显示
export function masks(stack) {
  return stack.map((s, i) => ({ id: s.id, mask: i === stack.length - 1 }));
}
