
// 提示气泡：定位、翻转、延迟、内容截断
export function place(anchor, tip, viewport, { gap = 6 } = {}) {
  const want = { x: anchor.x + anchor.w / 2 - tip.w / 2, y: anchor.y - tip.h - gap, side: 'top' };
  // 上方放不下就翻到下方
  if (want.y < 0) {
    want.y = anchor.y + anchor.h + gap;
    want.side = 'bottom';
  }
  // 水平方向夹在视口内
  if (want.x < 0) want.x = 0;
  if (want.x + tip.w > viewport.w) want.x = Math.max(0, viewport.w - tip.w);
  return want;
}

// 延迟：进入要等一会，离开要立刻，否则失焦后提示还挂着
export function createTimer({ showDelay = 200, hideDelay = 0, now = () => Date.now() } = {}) {
  let showAt = null, hideAt = null;
  return {
    enter() { showAt = now() + showDelay; hideAt = null; },
    leave() { hideAt = now() + hideDelay; showAt = null; },
    visible() {
      const t = now();
      if (hideAt !== null) return t < hideAt;
      if (showAt !== null) return t >= showAt;
      return false;
    },
    forceHide() { showAt = null; hideAt = null; },
  };
}

// 内容：太长要截断，但截断点不能切在标签中间
export function truncate(text, max) {
  const s = String(text ?? '');
  if (s.length <= max) return { text: s, truncated: false };
  return { text: s.slice(0, max) + '…', truncated: true };
}
