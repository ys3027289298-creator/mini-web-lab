
// 横幅生命周期：多层缓存联动失效、CDN 刷新、版本号地址、渲染前兜底、
// 下线事件消息联动、运营二次确认。事故背景见 banner/README.md。

// ---------------------------------------------------------------------------
// 1. 带 TTL 的一层缓存
// ---------------------------------------------------------------------------
export function createTtlCache(name, { now = () => Date.now() } = {}) {
  const store = new Map();
  return {
    name,
    set(key, value, ttlMs) { store.set(key, { value, expireAt: now() + ttlMs }); },
    get(key) {
      const rec = store.get(key);
      if (!rec) return undefined;
      if (now() >= rec.expireAt) { store.delete(key); return undefined; }
      return rec.value;
    },
    has(key) { return this.get(key) !== undefined; },
    delete(key) { return store.delete(key); },
    // 清理范围：本层里键名包含横幅标识的条目
    keysWith(id) { return [...store.keys()].filter((k) => k.includes(id)); },
    // 失效条数 = 本层含该标识的键数
    invalidate(id) {
      const keys = this.keysWith(id);
      for (const k of keys) store.delete(k);
      return keys.length;
    },
    size() { return store.size; },
  };
}

// 总清理条目数：各层里含该标识的键之和
export function totalInvalidated(layers, id) {
  return layers.reduce((sum, layer) => sum + layer.invalidate(id), 0);
}

// ---------------------------------------------------------------------------
// 2. CDN 边缘刷新：按路径批量提交，频率受接口限流约束
// ---------------------------------------------------------------------------
export function createCdnPurger({ maxPerBatch = 10, intervalMs = 1000, now = () => Date.now() } = {}) {
  const batches = [];
  let windowStart = -Infinity;
  let submittedInWindow = 0;
  return {
    batches,
    // 返回实际提交的批次；超出限流的路径顺延到下一个窗口
    submit(paths) {
      const pending = [...paths];
      while (pending.length) {
        if (now() - windowStart >= intervalMs) { windowStart = now(); submittedInWindow = 0; }
        const room = maxPerBatch - submittedInWindow;
        if (room <= 0) { windowStart += intervalMs; submittedInWindow = 0; continue; }
        const slice = pending.splice(0, room);
        submittedInWindow += slice.length;
        batches.push({ at: now(), paths: slice });
      }
      return batches.length;
    },
  };
}

// ---------------------------------------------------------------------------
// 3. 图片地址带内容哈希作为版本号；内容不变则地址不变（可复用强缓存）
// ---------------------------------------------------------------------------
export function hashContent(content) {
  let h = 5381;
  const s = String(content);
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(16).padStart(8, '0');
}

export function versionedUrl(baseUrl, content) {
  const sep = baseUrl.includes('?') ? '&' : '?';
  return `${baseUrl}${sep}v=${hashContent(content)}`;
}

// ---------------------------------------------------------------------------
// 4. 渲染前兜底：只对即将到期的横幅走不走缓存的查库校验
// ---------------------------------------------------------------------------
export function shouldRevalidate(banner, now, { nearWindowMs = 30 * 60 * 1000 } = {}) {
  if (banner.status !== 'online') return false;
  // 即将到期由结束时间定出
  return banner.endAt - now <= nearWindowMs && banner.endAt > now;
}

// ---------------------------------------------------------------------------
// 5. 消息总线：下线事件多消费方，失败重试，重试耗尽告警，不静默丢
// ---------------------------------------------------------------------------
export function createMessageBus({ retries = 2, now = () => Date.now() } = {}) {
  const alerts = [];
  const delivered = [];
  const consumers = new Map();
  return {
    alerts,
    delivered,
    subscribe(topic, fn) {
      if (!consumers.has(topic)) consumers.set(topic, []);
      consumers.get(topic).push(fn);
    },
    async publish(msg) {
      const results = [];
      for (const fn of consumers.get(msg.topic) ?? []) {
        let attempt = 0;
        let ok = false;
        let lastError;
        // 最多 retries 次重试，仍失败则告警
        while (attempt <= retries && !ok) {
          try { await fn(msg, { attempt }); ok = true; }
          catch (err) { lastError = err; attempt++; }
        }
        if (ok) delivered.push({ topic: msg.topic, id: msg.id });
        else alerts.push({ at: now(), topic: msg.topic, id: msg.id, error: String(lastError) });
        results.push(ok);
      }
      return results;
    },
  };
}

// ---------------------------------------------------------------------------
// 6. 运营二次确认：确认内容含影响页面与近七天曝光量
// ---------------------------------------------------------------------------
// 曝光量由近七天埋点统计给出
export function exposureLast7Days(trackEvents, now, dayMs = 24 * 60 * 60 * 1000) {
  return trackEvents
    .filter((e) => e.at > now - 7 * dayMs && e.at <= now)
    .reduce((sum, e) => sum + e.count, 0);
}

export function buildConfirm(change, { trackEvents = [], now = () => Date.now() } = {}) {
  return {
    requiresConfirm: true,
    action: `${change.from} -> ${change.to}`,
    bannerId: change.bannerId,
    pages: change.pages,
    estimatedExposure: exposureLast7Days(trackEvents, now()),
    token: `confirm:${change.bannerId}:${change.from}-${change.to}`,
  };
}

// ---------------------------------------------------------------------------
// 7. 方案对照：主动刷新 vs 缩短过期时间，按及时性与源站负载两条指标选
// ---------------------------------------------------------------------------
// 主动刷新：滞后≈失效链路耗时（小），每次写操作产生失效开销
// 缩短 TTL：滞后≈TTL/2（平均），源站请求量与 TTL 成反比
export function compareStrategies({ ttlMs, invalidationCostMs = 200, writePerDay = 100, baseRps = 1000 }) {
  const refresh = {
    strategy: 'active_refresh',
    lagMs: invalidationCostMs,
    originRps: baseRps + (writePerDay * 2) / 86400, // 每次写附带的失效请求摊到全天
  };
  const shortTtl = {
    strategy: 'short_ttl',
    lagMs: ttlMs / 2,
    originRps: baseRps + 86400000 / ttlMs, // TTL 越短，回源越频繁
  };
  return {
    options: [refresh, shortTtl],
    // 及时性取滞后更小者，负载取回源 RPS 更小者
    pickByTimeliness: refresh.lagMs <= shortTtl.lagMs ? refresh.strategy : shortTtl.strategy,
    pickByLoad: refresh.originRps <= shortTtl.originRps ? refresh.strategy : shortTtl.strategy,
  };
}

// ---------------------------------------------------------------------------
// 8. 装配：一次下线贯穿全部环节，重放幂等
// ---------------------------------------------------------------------------
export function createBannerSystem({
  now = () => Date.now(),
  originTtlMs = 12 * 60 * 60 * 1000,
  cdnTtlMs = 24 * 60 * 60 * 1000,
  nearWindowMs = 30 * 60 * 1000,
  cdnBatch = 10,
  cdnIntervalMs = 1000,
} = {}) {
  const db = new Map();
  const origin = createTtlCache('origin', { now });
  const cdn = createTtlCache('cdn', { now });
  const bus = createMessageBus({ now });
  const purger = createCdnPurger({ maxPerBatch: cdnBatch, intervalMs: cdnIntervalMs, now });
  const calls = { db: 0, originHit: 0, cdnHit: 0 };

  function cacheKey(bannerId) { return `banner:${bannerId}:detail`; }
  function cdnPath(bannerId) { return `/api/banner/${bannerId}`; }

  // 读路径：CDN -> 源站缓存 -> 库，逐级回填
  function read(bannerId) {
    const key = cacheKey(bannerId);
    const fromCdn = cdn.get(key);
    if (fromCdn) { calls.cdnHit++; return fromCdn; }
    const fromOrigin = origin.get(key);
    if (fromOrigin) { calls.originHit++; cdn.set(key, fromOrigin, cdnTtlMs); return fromOrigin; }
    calls.db++;
    const fromDb = db.get(bannerId);
    if (fromDb) {
      // 缓存存副本：库后续变更不应穿透到未失效的缓存条目
      const snapshot = { ...fromDb };
      origin.set(key, snapshot, originTtlMs);
      cdn.set(key, snapshot, cdnTtlMs);
    }
    return fromDb;
  }

  // 渲染：先读缓存，即将到期再走一次不走缓存的查库兜底
  function render(bannerId) {
    const cached = read(bannerId);
    if (!cached) return { shown: false, reason: 'missing' };
    if (shouldRevalidate(cached, now(), { nearWindowMs })) {
      calls.db++;
      const fresh = db.get(bannerId);
      // 兜底发现状态已变（如下线），以库为准，不再展示
      if (!fresh || fresh.status !== 'online') return { shown: false, reason: 'revalidated_offline' };
      return { shown: true, banner: fresh, revalidated: true };
    }
    return cached.status === 'online'
      ? { shown: true, banner: cached, revalidated: false }
      : { shown: false, reason: 'status_offline' };
  }

  // 写操作联动清缓存：源站各层 -> CDN 边缘刷新 -> 图片版本号
  function applyStatus(bannerId, status, { imageContent = null } = {}) {
    const banner = db.get(bannerId);
    if (!banner) return { ok: false, reason: 'missing' };
    // 幂等：同一次下线重放两次，展示状态一致，不重复发事件
    if (banner.status === status) return { ok: true, idempotent: true, banner };

    banner.status = status;
    banner.updatedAt = now();
    if (imageContent !== null) banner.imageUrl = versionedUrl(banner.imageBase, imageContent);

    const key = cacheKey(bannerId);
    // 清理范围由含横幅标识的键定出，条数为各层之和
    const removed = totalInvalidated([origin, cdn], key);
    // 只清源站不清边缘是反例：这里主动刷新边缘，按路径批量提交
    purger.submit([cdnPath(bannerId)]);

    const event = { topic: 'banner.status_changed', id: bannerId, status, at: now() };
    return { ok: true, idempotent: false, removed, cdnBatches: purger.batches.length, event, banner };
  }

  // 下线：状态落库 + 联动清缓存 + 发消息（消费方至少含横幅服务与价格服务）
  async function takeOffline(bannerId, { confirmToken = null, expectedToken = null, imageContent = null } = {}) {
    if (confirmToken !== expectedToken) return { ok: false, reason: 'confirm_required' };
    const res = applyStatus(bannerId, 'offline', { imageContent });
    if (!res.ok) return res;
    if (!res.idempotent) await bus.publish(res.event);
    return res;
  }

  return {
    db, origin, cdn, bus, purger, calls,
    cacheKey, cdnPath,
    create(banner) { db.set(banner.id, { ...banner, updatedAt: now() }); },
    read,
    render,
    applyStatus,
    takeOffline,
    subscribe: bus.subscribe.bind(bus),
  };
}
