
// 折叠面板：单开多开、状态保持、可访问性属性
export function toggle(state, id, { mode = "single" } = {}) {
  const open = new Set(state.open ?? []);
  if (open.has(id)) {
    open.delete(id);
  } else {
    // 单开模式下要先关掉别的，否则会同时展开多个
    if (mode === "single") open.clear();
    open.add(id);
  }
  return { open: [...open], mode };
}

// 属性：展开与否要落到 aria 上，读屏才知道
export function aria(id, openSet) {
  const isOpen = (openSet ?? []).includes(id);
  return {
    "aria-expanded": String(isOpen),
    "aria-controls": "panel-" + id,
    hidden: !isOpen,
  };
}

// 保持：刷新之后要恢复用户之前的展开状态
export function persist(state, storage) {
  storage.set("accordion", JSON.stringify({ open: state.open ?? [], mode: state.mode ?? "single" }));
  return { saved: true };
}

export function restore(storage, { mode = "single" } = {}) {
  const raw = storage.get("accordion");
  if (!raw) return { open: [], mode };
  try {
    const v = JSON.parse(raw);
    return { open: Array.isArray(v.open) ? v.open : [], mode: v.mode ?? mode };
  } catch {
    return { open: [], mode };
  }
}
