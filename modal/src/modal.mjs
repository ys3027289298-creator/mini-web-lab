
// 模态层：层叠顺序、滚动锁定、焦点约束、关闭原因
export function createStack(lock = null) {
  const layers = [];
  return {
    open(id, { onClose } = {}) {
      if (layers.some((l) => l.id === id)) return { ok: false, reason: 'exists' };
      layers.push({ id, onClose });
      // 层数即锁的引用计数：第二层打开只加计数，不重复上锁
      lock?.lock();
      return { ok: true, z: 1000 + layers.length };
    },
    close(id) {
      const i = layers.findIndex((l) => l.id === id);
      if (i < 0) return { ok: false, reason: 'not_found' };
      // 只能关最上面的，否则下层会突然变成可交互
      if (i !== layers.length - 1) return { ok: false, reason: 'not_top' };
      const [l] = layers.splice(i, 1);
      l.onClose?.('manual');
      // 只有最后一层关闭时才真正解锁
      lock?.unlock();
      return { ok: true };
    },
    top() { return layers[layers.length - 1] ?? null; },
    get depth() { return layers.length; },
    // 有没有需要锁滚动的层
    locksScroll() { return layers.length > 0; },
  };
}

// 弹层滚动容器：高度 = 可视区高度减去弹层上下边距，自己成为独立滚动容器
export function layerMaxHeight(viewH, { top = 0, bottom = 0 } = {}) {
  return Math.max(0, viewH - top - bottom);
}

// 滚动范围要落在弹层上而不是页面：overscroll-behavior 阻断滚动链，
// 层内滚到底后不会把触摸事件继续传给下面的页面
export function layerScrollBox(viewH, insets = {}) {
  return {
    maxHeight: layerMaxHeight(viewH, insets),
    overflowY: 'auto',
    overscrollBehavior: 'contain',
  };
}

// 滚动锁定：按层引用计数，只有第一个层真正上锁、最后一个层真正解锁。
// 上锁时记录页面偏移，用固定定位锁死；解锁时把位置还原成记录值，
// 否则 body 的 fixed 一撤，页面会跳回顶部。
export function createScrollLock(doc) {
  let saved = null;
  let count = 0;
  const style = () => doc.body.style;
  return {
    // 返回 true 表示这次调用真正上了锁；已有层时只加计数
    lock() {
      if (count > 0) { count++; return false; }
      count = 1;
      const body = style();
      saved = {
        overflow: body.overflow ?? '',
        position: body.position ?? '',
        top: body.top ?? '',
        left: body.left ?? '',
        width: body.width ?? '',
        x: doc.scrollX ?? 0,
        y: doc.scrollY ?? 0,
      };
      // overflow 隐藏只在小屏有效；固定定位才能锁死页面，同时弹层自己滚
      body.overflow = 'hidden';
      body.position = 'fixed';
      body.top = `-${saved.y}px`;
      body.left = `-${saved.x}px`;
      body.width = '100%';
      return true;
    },
    // 返回 true 表示这次调用真正解了锁；还有层时只减计数
    unlock() {
      if (count === 0) return false;
      if (count > 1) { count--; return false; }
      count = 0;
      const body = style();
      body.overflow = saved.overflow;
      body.position = saved.position;
      body.top = saved.top;
      body.left = saved.left;
      body.width = saved.width;
      // 解锁后位置等于加锁时记录的位置
      doc.scrollTo?.(saved.x, saved.y);
      saved = null;
      return true;
    },
    get locked() { return count > 0; },
    get count() { return count; },
  };
}

// 关闭原因要区分，点击遮罩关闭和按 Esc 关闭对业务的含义不同
export function shouldClose(reason, { closeOnMask = true, closeOnEsc = true } = {}) {
  if (reason === 'mask') return closeOnMask;
  if (reason === 'esc') return closeOnEsc;
  return true;
}
