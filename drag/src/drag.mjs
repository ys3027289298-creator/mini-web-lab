
// 拖放交互：拖拽阈值、放置位置、排序计算
export function exceedsThreshold(start, cur, { threshold = 5 } = {}) {
  return Math.hypot(cur.x - start.x, cur.y - start.y) >= threshold;
}

// 插入位置：根据指针在列表项中的相对位置决定插前还是插后
export function insertIndex(items, pointerY, { itemHeight } = {}) {
  if (!items?.length || !(itemHeight > 0)) return 0;
  const raw = Math.floor(pointerY / itemHeight);
  return Math.max(0, Math.min(items.length, raw));
}

// 排序：把 from 移到 to，其余顺移
export function reorder(list, from, to) {
  if (from < 0 || from >= list.length || to < 0 || to > list.length) return list;
  const out = [...list];
  const [item] = out.splice(from, 1);
  out.splice(to > from ? to - 1 : to, 0, item);
  return out;
}

// 自动滚动：拖到边缘时滚动，速度与距离边缘的距离成反比
export function autoScrollSpeed(pointerY, viewport, { edge = 50, maxSpeed = 20 } = {}) {
  if (pointerY < edge) return -Math.round(maxSpeed * (1 - pointerY / edge));
  if (pointerY > viewport.h - edge) {
    return Math.round(maxSpeed * (1 - (viewport.h - pointerY) / edge));
  }
  return 0;
}
