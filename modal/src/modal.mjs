
// 模态层：层叠顺序、滚动锁定、焦点约束、关闭原因
export function createStack() {
  const layers = [];
  return {
    open(id, { onClose } = {}) {
      if (layers.some((l) => l.id === id)) return { ok: false, reason: 'exists' };
      layers.push({ id, onClose });
      return { ok: true, z: 1000 + layers.length };
    },
    close(id) {
      const i = layers.findIndex((l) => l.id === id);
      if (i < 0) return { ok: false, reason: 'not_found' };
      // 只能关最上面的，否则下层会突然变成可交互
      if (i !== layers.length - 1) return { ok: false, reason: 'not_top' };
      const [l] = layers.splice(i, 1);
      l.onClose?.('manual');
      return { ok: true };
    },
    top() { return layers[layers.length - 1] ?? null; },
    get depth() { return layers.length; },
    // 有没有需要锁滚动的层
    locksScroll() { return layers.some((l) => l.id); },
  };
}

// 滚动锁定：锁的时候要记住原来的值，解锁时恢复
export function createScrollLock(doc) {
  let saved = null;
  return {
    lock() {
      if (saved !== null) return false;
      saved = doc.body.style.overflow ?? '';
      doc.body.style.overflow = 'hidden';
      return true;
    },
    unlock() {
      if (saved === null) return false;
      doc.body.style.overflow = saved;
      saved = null;
      return true;
    },
    get locked() { return saved !== null; },
  };
}

// 关闭原因要区分，点击遮罩关闭和按 Esc 关闭对业务的含义不同
export function shouldClose(reason, { closeOnMask = true, closeOnEsc = true } = {}) {
  if (reason === 'mask') return closeOnMask;
  if (reason === 'esc') return closeOnEsc;
  return true;
}
