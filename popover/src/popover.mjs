
// 浮层：定位、翻转、边界夹住、自动关闭
export function position(anchor, popover, viewport, { gap = 8 } = {}) {
  let x = anchor.x + anchor.width / 2 - popover.width / 2;
  let y = anchor.y + anchor.height + gap;
  let flipped = false;
  // 下面放不下就翻到上面
  if (y + popover.height > viewport.height) {
    y = anchor.y - popover.height - gap;
    flipped = true;
  }
  x = Math.max(0, Math.min(viewport.width - popover.width, x));
  y = Math.max(0, Math.min(viewport.height - popover.height, y));
  return { x, y, flipped };
}

// 自动关闭：点外面关，点里面不关，点另一个浮层只关旧的
export function outsideClick(target, popoverPath) {
  return { close: !popoverPath.includes(target) };
}

// 层级：后打开的要在上面，层级由打开顺序定出
export function zIndex(stack, id) {
  const i = stack.indexOf(id);
  return { z: 1000 + (i < 0 ? stack.length : i) };
}

// 内容：太长要滚动，滚动区域的上限由视口高度定出
export function maxHeight(viewport, { ratio = 0.6 } = {}) {
  return Math.floor(viewport.height * ratio);
}
