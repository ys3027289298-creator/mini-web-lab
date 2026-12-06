
// 步骤条：当前步骤、可回退范围、跳步限制、完成判定
export function state(steps, currentIndex) {
  return steps.map((s, i) => ({
    ...s,
    status: i < currentIndex ? "done" : i === currentIndex ? "active" : "todo",
  }));
}

// 可回退范围：已经完成的可以点回去，未到达的不能点
export function canGo(targetIndex, currentIndex, { allowSkip = false } = {}) {
  if (targetIndex < 0 || targetIndex > currentIndex) {
    return { ok: allowSkip && targetIndex >= 0, reason: "ahead_of_current" };
  }
  return { ok: true };
}

// 跳步：某些步骤是条件分支，跳过的要标记
export function applySkip(steps, skipIds) {
  const set = new Set(skipIds ?? []);
  return steps.map((s) => (set.has(s.id) ? { ...s, status: "skipped" } : s));
}

// 完成：全部步骤都完成或被跳过才算走完
export function isComplete(steps) {
  return steps.every((s) => s.status === "done" || s.status === "skipped");
}
