# drawer

右侧滑出抽屉的纯逻辑模块：层级常量、宽度上限、关闭条件、背景滚动锁定、
焦点陷阱、关闭动画时序、移动端手势方向判定，以及可重放的开关状态机。

```bash
# 跑抽屉自检（node:test）
node --test drawer/

# 跑仓库全部自检
npm test

# 最小调用示例 + 验收冒烟（层级/宽度误差、焦点逃逸、重放确定性）
node drawer/demo.mjs
```

## 修复口径

- 层级：遮罩与抽屉共用 `resolveThemeConfig()` 产出的同一套 `zIndex` 常量
  （默认 `backdrop: 10`、`drawer: 11`），不变量是 `drawer > backdrop`；
  服务端下发配置写反时解析器会校正。组件样式只通过 `layerStyle(role)` 取 z-index。
- 宽度：`drawerWidthCap(viewport, side, theme)` 取 `floor(视口对应轴 ×
  drawer.widthViewportRatio)`，再受 `drawer.maxWidth` 约束且不超过视口。
  比例与绝对上限都在主题配置里（模拟数据库 theme 记录，`createThemeConfigStore`
  的 `update` 对应后台改配置、`snapshot` 对应服务端下发）。
  `layoutDrawer()` 连带核算关闭按钮矩形，`buttonOnScreen` 为真才算按钮回来。
- 滚动锁定：打开时给根元素加常量类 `SCROLL_LOCK_CLASS = 'drawer-scroll-locked'`，
  `createRootScrollLock(root)` 用引用计数管理；组件卸载清理（含路由切换，
  见状态机 `unmount` 事件）无条件 `forceRelease`/`unlock`，不等关闭动画。
- 焦点：`trapTab()` 拦截 Tab 默认行为并在 `collectFocusable()` 选出的抽屉内
  可用元素间循环（Shift+Tab 反向、头尾 wrap）；`createFocusTrap()` 可直接接
  DOM 事件。打开落点由 `initialFocusTarget()` 决定（关闭按钮优先）。
- 动画：`closeAnimationPlan()` 声明是否需要等 `animationend`；状态机在
  `request-close` 后停在 `closing` 且 `mounted=true`，收到 `animation-end`
  才进入 `closed` 并产出卸载/清理命令。`prefersReducedMotion` 或时长为 0 时立即收尾。
- 手势：`classifyGesture()` 只看轨迹起始几帧的净位移主方向（水平/垂直、
  左右上下），`decideSwipeClose()` 只把“水平向右且超过阈值”判为右滑关闭；
  向左的横向滚动、纵向滚动、抖动都不关闭；起点在横向滚动区时显式避让。
- 确定性：`drawerReducer(state, event)` 是纯函数，`replayDrawer(events)`
  重放同一串交互两次结果深相等；`acceptanceReport()` 用独立基准核算层级与
  宽度的相对误差（阈值 0.2）、焦点逃逸数与重放一致性。

原有 `place / clampSize / shouldClose / focusPlan` 的签名与行为保持不变，
`clampSize` 新增可选第四参 `theme`，不传时沿用基线 0.9 口径。
