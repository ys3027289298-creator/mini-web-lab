
// 合并窗口：由输入停顿的分布定出，取九十分位
export function mergeWindow(pauses, p = 0.9) {
  const xs = [...(pauses ?? [])].filter((x) => x >= 0).sort((a, b) => a - b);
  if (!xs.length) return 0;
  return xs[Math.min(xs.length - 1, Math.ceil(p * xs.length) - 1)];
}

// 写入次数：窗口定好之后，一次填写大约会落盘多少次
export function flushCount(gaps, windowMs) {
  return 1 + (gaps ?? []).filter((g) => g >= windowMs).length;
}

// 草稿：只在内存里的会随刷新丢光，必须有一个持久层
// 落盘按输入停顿合并，次数由 flushCount 估出来
export function createDraft({ backend = null, now = () => Date.now(), mergeMs = 0 } = {}) {
  let values = {};
  let lastInputAt = null;
  let pending = false;
  const due = () => pending && now() - lastInputAt >= mergeMs;
  return {
    input(name, value) {
      values[name] = value;
      lastInputAt = now();
      pending = true;
    },
    due,
    // 合并窗口内不落盘；页面卸载这类场景用 force 绕过合并
    flush({ force = false } = {}) {
      if (!backend) return { ok: false, reason: "no_backend", written: false };
      if (!pending) return { ok: true, written: false };
      if (!force && !due()) return { ok: true, written: false, deferred: true };
      backend.set("draft", { at: now(), values: { ...values } });
      pending = false;
      return { ok: true, written: true };
    },
    restore() {
      if (!backend) return null;
      const rec = backend.get("draft");
      if (!rec) return null;
      values = { ...rec.values };
      pending = false;
      lastInputAt = null;
      return { at: rec.at, values: { ...values } };
    },
    get values() { return { ...values }; },
    get pending() { return pending; },
  };
}
