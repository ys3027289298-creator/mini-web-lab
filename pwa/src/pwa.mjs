
// PWA：缓存策略、版本、更新提示、离线兜底
export function pickStrategy(req) {
  if (req.method !== 'GET') return 'network-only';
  if (req.type === 'navigate') return 'network-first';
  if (req.url.includes('/assets/')) return 'cache-first';
  if (req.url.includes('/api/')) return 'network-first';
  return 'stale-while-revalidate';
}

// 版本化缓存：新版本上线要清掉旧缓存，否则用户永远拿旧资源
export function cacheName(prefix, version) {
  return `${prefix}-v${version}`;
}

export function staleCaches(existing, { prefix, version }) {
  const cur = cacheName(prefix, version);
  return existing.filter((n) => n.startsWith(prefix + '-') && n !== cur);
}

// 更新提示：有新版本且用户正在使用，才提示
export function shouldPrompt({ hasUpdate, userActive, lastPromptAt, now, minIntervalMs = 3600000 }) {
  if (!hasUpdate) return false;
  if (!userActive) return false;
  if (typeof lastPromptAt === 'number' && now - lastPromptAt < minIntervalMs) return false;
  return true;
}

// 离线兜底：网络失败时返回缓存或兜底页
export function fallback(cacheHit, offlinePage) {
  if (cacheHit) return { source: 'cache', body: cacheHit };
  if (offlinePage) return { source: 'offline', body: offlinePage };
  return { source: 'none', body: null };
}
