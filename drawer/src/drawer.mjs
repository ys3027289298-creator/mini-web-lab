
// 抽屉：方向、宽度、遮罩、关闭条件
export function place(side, size, viewport) {
  const map = {
    left: { x: 0, y: 0, width: size, height: viewport.height },
    right: { x: viewport.width - size, y: 0, width: size, height: viewport.height },
    top: { x: 0, y: 0, width: viewport.width, height: size },
    bottom: { x: 0, y: viewport.height - size, width: viewport.width, height: size },
  };
  return map[side] ?? map.right;
}

// 宽度：不能超过视口，窄屏时退化成全屏
export function clampSize(size, viewport, side) {
  const max = ["left", "right"].includes(side) ? viewport.width : viewport.height;
  const ratio = side === "left" || side === "right" ? 0.9 : 0.9;
  return Math.min(size, Math.floor(max * ratio));
}

// 关闭：点击遮罩、按 Esc、点到外面都该关，但拖拽结束的那一刻不该关
export function shouldClose(event) {
  if (event.dragging) return { close: false, reason: "dragging" };
  if (event.key === "Escape") return { close: true, by: "escape" };
  if (event.backdrop) return { close: true, by: "backdrop" };
  return { close: false };
}

// 焦点：打开时要把焦点移进去，关闭时移回触发点，否则键盘用户会丢失位置
export function focusPlan(open, triggerId) {
  return open ? { focus: "drawer" } : { focus: triggerId ?? null };
}
