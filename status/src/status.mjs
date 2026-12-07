
// 状态：状态映射、颜色、跳转、超时
export function map(code, table) {
  const s = (table ?? {})[code] ?? { key: "unknown", tone: "neutral" };
  return s;
}

// 颜色：颜色由语气定出，不能由状态名直接拼 CSS 类，否则新增状态会没有样式
export function tone(key) {
  const table = { ok: "positive", done: "positive", fail: "negative", error: "negative", pending: "warning", unknown: "neutral" };
  return table[key] ?? "neutral";
}

// 超时：停留时间过长要标出来，让用户知道这个状态可能已经过期
export function stale(state, now, { maxAgeMs = 300000 } = {}) {
  const age = now - (state.at ?? 0);
  return { stale: age > maxAgeMs, ageMs: age };
}

// 汇总：多个状态合成一个总状态，任意一个失败则整体失败
export function aggregate(list) {
  if ((list ?? []).some((s) => tone(s.key) === "negative")) return { overall: "fail" };
  if (list.some((s) => tone(s.key) === "warning")) return { overall: "pending" };
  return { overall: "ok" };
}
