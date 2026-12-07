
// 轻提示：队列、时长、去重、优先级
export function enqueue(queue, msg, limit = 3) {
  const dup = queue.find((q) => q.text === msg.text);
  if (dup) return { queue, merged: true };
  const next = [...queue, msg];
  return { queue: next.length > limit ? next.slice(next.length - limit) : next, merged: false };
}

// 时长：按文字长度算，短的一秒半长的三秒
export function duration(text, { perChar = 80, min = 1500, max = 3000 } = {}) {
  return Math.min(max, Math.max(min, String(text).length * perChar));
}

// 优先级：错误优先于普通，同级按入队顺序
export function order(queue) {
  const rank = { error: 0, warn: 1, info: 2 };
  return [...queue].sort((a, b) => (rank[a.level] ?? 9) - (rank[b.level] ?? 9));
}
