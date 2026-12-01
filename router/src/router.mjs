
// 前端路由：哈希与历史两种、参数、守卫、重定向
export function createRouter({ mode = 'hash', routes = [] } = {}) {
  let current = null;
  const guards = [];
  const listeners = [];
  function parse(url) {
    if (mode === 'hash') {
      const i = url.indexOf('#');
      return i < 0 ? '/' : (url.slice(i + 1) || '/');
    }
    return url || '/';
  }
  function match(path) {
    for (const r of routes) {
      const rp = r.path.split('/').filter(Boolean);
      const sp = path.split('/').filter(Boolean);
      if (rp.length !== sp.length) continue;
      const params = {};
      let ok = true;
      for (let i = 0; i < rp.length; i++) {
        if (rp[i].startsWith(':')) params[rp[i].slice(1)] = decodeURIComponent(sp[i]);
        else if (rp[i] !== sp[i]) { ok = false; break; }
      }
      if (ok) return { route: r, params };
    }
    return null;
  }
  return {
    beforeEach(fn) { guards.push(fn); },
    onChange(fn) { listeners.push(fn); },
    async go(url, ctx = {}) {
      // 外层负责把 url 解析成路径；重定向走内部，不再二次解析
      return this._navigate(parse(url), ctx);
    },
    async _navigate(startPath, ctx = {}, depth = 0) {
      if (depth > 10) return false; // 重定向成环
      let path = startPath;
      for (const g of guards) {
        const r = await g({ path, ...ctx });
        if (r === false) return false;
        if (typeof r === 'string') path = r;
      }
      const m = match(path);
      if (!m) return false;
      if (m.route.redirect) return this._navigate(m.route.redirect, ctx, depth + 1);
      current = { path, params: m.params, route: m.route };
      for (const fn of listeners) fn(current);
      return true;
    },
    get current() { return current; },
  };
}
