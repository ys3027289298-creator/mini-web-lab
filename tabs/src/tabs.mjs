
// 标签页：激活切换、懒加载、缓存、键盘
export function activate(tabs, id, { keepAlive = true } = {}) {
  return tabs.map((t) => ({
    ...t,
    active: t.id === id,
    loaded: t.id === id ? true : (keepAlive ? t.loaded : false),
  }));
}

// 懒加载：没切过去的页不加载，首次切到时才拉数据
export function needLoad(tab) {
  return { load: tab.active && !tab.loaded };
}

// 缓存：切走的页默认保留状态，关掉的时候才销毁
export function destroy(tabs, id) {
  return tabs.map((t) => (t.id === id ? { ...t, loaded: false, state: null } : t));
}

// 键盘：左右箭头在标签间移动，Home 和 End 到两端
export function navigate(tabs, current, key) {
  const n = tabs.length;
  if (!n) return -1;
  const i = tabs.findIndex((t) => t.id === current);
  if (key === "Home") return 0;
  if (key === "End") return n - 1;
  if (key === "ArrowRight") return (i + 1 + n) % n;
  if (key === "ArrowLeft") return (i - 1 + n) % n;
  return i < 0 ? 0 : i;
}
