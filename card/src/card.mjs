
// 卡片：骨架过渡、图片比例、折叠内容、操作区
export function ratio(box, { ratio: r = 16 / 9 } = {}) {
  return { width: box.width, height: Math.round(box.width / r) };
}

// 骨架：内容还没到时给占位，占位的高度要和真实内容接近，否则会跳动
export function skeletonState(loading, height) {
  return loading ? { show: true, height } : { show: false, height: 0 };
}

// 折叠：内容超过行数就截断，展开之后高度变化要平滑
export function clamp(lines, { max = 3 } = {}) {
  return { visible: lines.slice(0, max), hidden: Math.max(0, lines.length - max), truncated: lines.length > max };
}

// 操作区：操作数量太多时收进更多菜单
export function actions(list, { max = 3 } = {}) {
  if (list.length <= max) return { inline: list, more: [] };
  return { inline: list.slice(0, max - 1), more: list.slice(max - 1) };
}
