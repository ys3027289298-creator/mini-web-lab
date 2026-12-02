
// 登录守卫：回跳目标编解码与白名单、等待路由就绪、令牌持久化/过期/登出
//
// 守卫方式二选一，按「漏检数 → 管理成本」排序：
//   1. 全局钩子（本实现）：router 的所有跳转都经过 beforeEach，新增路由不存在绕过路径，
//      漏检数 0；管理成本是每个守卫只需注册一次，公开路由用 meta.public 标注。
//   2. 路由配置里声明 meta.auth：可读性最好，但每新增一条受保护路由都要记得打标，
//      漏检数随路由数增长，且要改所有定义。
// 因此这里用全局钩子，并把「公开」设为需要显式声明的例外（默认要求登录，fail-closed）。

const DEFAULT_TTL = 24 * 60 * 60 * 1000;

// 匹配只看路径，查询串和锚点单独保留
function routePathOf(path) {
  const i = path.search(/[?#]/);
  return i < 0 ? path : path.slice(0, i);
}

// 目标地址校验：站内相对路径（含同源绝对地址），或 host 在白名单内的绝对地址。
// 不做先解码再解析——%2F%2F 解码后会变成 //，绕过同源判断。
export function sanitizeRedirect(raw, { allowedHosts = [], baseOrigin = 'http://localhost' } = {}) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s) return null;
  let u;
  try { u = new URL(s, baseOrigin); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null; // javascript:/data: 等
  const base = new URL(baseOrigin);
  if (u.origin === base.origin) {
    // 站内：只留路径；但解码后以 // 或含反斜杠的路径会被部分客户端当外域，拒绝
    let decoded;
    try { decoded = decodeURIComponent(u.pathname); } catch { return null; }
    if (decoded.startsWith('//') || decoded.includes('\\')) return null;
    if (/[\u0000-\u001f\u007f]/.test(s)) return null; // 空白/控制字符不可信赖
    // hash 与 query 原样保留
    return u.pathname + u.search + u.hash;
  }
  if (allowedHosts.includes(u.host)) return u.href;
  return null;
}

// 登录页地址带上编码后的目标，解码时要能原样还原（#锚点也算在目标里）
export function loginUrlWith(loginPath, target) {
  return `${loginPath}?redirect=${encodeURIComponent(target)}`;
}

export function readRedirectFrom(url) {
  const i = typeof url === 'string' ? url.indexOf('?') : -1;
  if (i < 0) return null;
  const q = new URLSearchParams(url.slice(i));
  return q.get('redirect');
}

export function createAuthGuard({
  router,
  storage,
  loginPath = '/login',
  homePath = '/',
  allowedHosts = [],
  baseOrigin = 'http://localhost',
  tokenKey = 'auth.token',
  returnKey = 'auth.returnTo',
  ttlMs = DEFAULT_TTL,
  now = () => Date.now(),
  isPublic = (route) => route?.meta?.public === true,
  // 白名单外域的回跳交给浏览器，默认只在返回值里给出，便于测试与宿主接入
  externalNavigate = (url) => url,
} = {}) {
  // 路由就绪信号：由挂载路由表的那一方显式 markReady，不用定时器猜
  let readyFlag = false;
  let resolveReady;
  const readyPromise = new Promise((resolve) => { resolveReady = resolve; });
  function markReady() {
    if (readyFlag) return;
    readyFlag = true;
    resolveReady();
  }
  function whenReady() { return readyPromise; }

  function clearToken() { storage.remove(tokenKey); }

  // 令牌与过期放在同一份持久化记录里：storage 的 TTL 负责过期，读不到即视为未登录
  function setToken(token, { expiresAt } = {}) {
    const ttl = expiresAt ? expiresAt - now() : ttlMs;
    // 已过期的不落盘，避免 storage 把 0 当成「不设过期」而永久保留
    if (ttl <= 0) { clearToken(); return; }
    storage.set(tokenKey, { value: token, expiresAt: now() + ttl }, { ttlMs: ttl });
  }
  function token() {
    const rec = storage.get(tokenKey);
    return rec ? rec.value : null;
  }
  function isAuthed() { return token() !== null; }

  function storeReturnTo(target) {
    if (target) storage.set(returnKey, target, { ttlMs: ttlMs });
  }
  function takeReturnTo() {
    const v = storage.get(returnKey);
    storage.remove(returnKey);
    return v ?? null;
  }

  // 路由匹配用于判断是否公开；未挂上的路由表返回 null，此时按 fail-closed 处理
  function routeFor(path) {
    return router.match ? router.match(path)?.route ?? null : null;
  }

  async function guard({ path }) {
    // 刷新后直接落在受保护页：此时路由表可能还没挂上，先等就绪信号
    await whenReady();
    if (routePathOf(path) === loginPath) return true; // 登录页自己不再触发登录
    const route = routeFor(path);
    if (route && isPublic(route)) return true;
    if (isAuthed()) return true;
    // 未登录：记住目标（仅站内/白名单），转登录页
    const target = sanitizeRedirect(path, { allowedHosts, baseOrigin });
    storeReturnTo(target);
    return loginUrlWith(loginPath, target ?? homePath);
  }

  // 登录成功后调用：可选传入表单/URL 里读到的 target，否则用守卫暂存的
  async function completeLogin({ token: t = null, expiresAt, redirect = null } = {}) {
    if (t !== null) setToken(t, { expiresAt });
    const stored = takeReturnTo();
    const raw = redirect ?? stored;
    const target = sanitizeRedirect(raw, { allowedHosts, baseOrigin }) ?? homePath;
    await whenReady(); // 拿令牌 → 拉用户信息 → 挂路由表，这之后地址才有效
    if (/^https?:/i.test(target)) return externalNavigate(target); // 白名单内的外域
    if (await router.navigate(target)) return true;
    // 目标已不在路由表里（被删的旧链接等）时退回首页，避免停在空白页
    return target === homePath ? false : router.navigate(homePath);
  }

  function logout() {
    clearToken();
    storage.remove(returnKey);
  }

  router.beforeEach(guard);

  return {
    guard,
    markReady,
    whenReady,
    completeLogin,
    logout,
    isAuthed,
    token,
    setToken,
    sanitize: (raw) => sanitizeRedirect(raw, { allowedHosts, baseOrigin }),
    landing: async () => { await whenReady(); return router.current?.path ?? null; },
  };
}
