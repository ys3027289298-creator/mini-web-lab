
// 横幅：排期、优先级、频次控制、关闭记忆
export function active(banner, now) {
  if (banner.startAt !== undefined && now < banner.startAt) return { active: false, reason: 'not_started' };
  if (banner.endAt !== undefined && now > banner.endAt) return { active: false, reason: 'ended' };
  if (banner.offline) return { active: false, reason: 'offline' };
  return { active: true };
}

// 优先级：多个同时符合条件时只展示优先级最高的
export function pick(list, now) {
  const ok = list.filter((b) => active(b, now).active);
  if (!ok.length) return null;
  return ok.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))[0];
}

// 频次：同一个横幅对同一个用户多久展示一次，避免反复打扰
export function frequency(state, { maxPerWindow = 3, windowMs = 86400000, now = () => Date.now() } = {}) {
  const t = now();
  const recent = (state.shownAt ?? []).filter((x) => t - x < windowMs);
  return { shown: recent.length, allowed: recent.length < maxPerWindow, recent };
}

// 关闭：关掉之后一段时间内不再展示
export function dismissed(state, now, { cooldownMs = 7 * 86400000 } = {}) {
  const at = state.dismissedAt;
  // 用 === undefined 判断：时间戳 0 是一个合法时刻
  if (at === undefined || at === null) return false;
  return now - at < cooldownMs;
}
