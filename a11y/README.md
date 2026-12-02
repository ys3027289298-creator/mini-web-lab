# a11y

`node --test` 跑自检。

## 三条修复方案

- 焦点管理 `createFocusManager`：打开时把焦点移到弹窗内第一个可聚焦元素（没有则聚焦弹窗容器），关闭时还回打开前的元素；原元素已从 DOM 移除时走 `fallback`，避免焦点掉到页面顶部。重复 open/close 不会覆盖或二次改焦点。
- 错误提示 `fieldError`：始终返回可朗读的 `message` 文本节点，并把它与已有 `aria-describedby` 合并关联到输入框；同时打 `aria-invalid`。无错时撤掉错误描述、保留原有 hint。
- 自定义下拉 `createCombobox`：↑/↓ 移动（未展开时打开并落到首/末项）、Enter 选中、Esc 关闭、Tab 交给浏览器离开并收起，另支持 Home/End 与首字母跳转；输出 `role=combobox`、`aria-expanded`、`aria-controls`、`aria-activedescendant` 及选项的 `role=option`/`aria-selected`。

## 达标率

`auditPage(snapshot)` 返回 `{ violations, rates }`：

- `keyboard` = 键盘可达的交互元素数 / 应可达的交互元素数
- `errorCoverage` = 带 `aria-describedby` 关联错误的输入框数 / 总输入框数
- `focus` = 关闭后焦点正确返回的次数 / 弹窗打开次数

分母为 0 时记 1。任一比值低于验收线即有漏：`failingMetrics(rates, thresholds)` 不写死门槛，由产品验收线传入。扫描纯函数、按 `code`+`id` 固定排序，同一快照两次扫描产出同一清单。

## 优先级与改造方式

- `rankRepairs`：优先级 = 受影响用户比例 × 不可用严重程度，不按审计扣分排序。
- `compareRemediations`：补 `role`/键盘事件 vs 换原生元素，按「要改的选择器数量 → 漏检风险」排序。
- 反例防护：给非交互元素硬加 `tabindex=0` 会被报成 `tabindex-inflation`，且不会让键盘可达率虚高。
