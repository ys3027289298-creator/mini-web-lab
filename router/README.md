# router

`node --test` 跑自检。

## 登录回跳（`src/auth.mjs`）

```js
const auth = createAuthGuard({ router, storage, baseOrigin: location.origin, ttlMs, allowedHosts });
// 挂载路由表之后：
auth.markReady();
// 登录表单提交成功、拿到令牌之后：
await auth.completeLogin({ token, expiresAt, redirect: readRedirectFrom(location.search) });
```

三个决策点：

- **目标地址的传递方式**：目标编码进登录页的 `?redirect=`（`encodeURIComponent`，hash 随目标整体编码），同时暂存到 `storage`，刷新登录页也能恢复。落点前一律过 `sanitizeRedirect`：站内相对路径，或 host 在白名单内；`//evil.com`、`/\evil.com`、`javascript:`、`%2F%2F…` 均拒绝。
- **路由就绪的判定**：`markReady()` 显式发信号，`whenReady()` 返回同一个 Promise。守卫与 `completeLogin` 都先等它，没有定时器。路由表挂载完成后调用一次 `markReady()`，不可省略。
- **登录状态的持久化**：令牌与过期时间作为一条记录写入 `storage`（TTL 负责过期，读不到即未登录）。`logout()` 清理令牌与暂存目标。已过期的令牌不会落盘。

刷新落在受保护页时，守卫会先等就绪再判断，令牌还在就直接命中，不会被弹回登录页。

守卫方式选全局钩子：所有跳转都经过 `beforeEach`，新增路由不会漏检；公开路由用 `meta.public: true` 显式例外（默认要求登录）。
