# toolbar

工具栏的纯逻辑模块：实测宽度容量计算、按使用频次决定收起顺序、分组更多菜单、窄屏底部操作条断点、菜单键盘焦点管理、多语言宽度余量。不依赖 DOM 与第三方库，尺寸由调用方把实测宽度传入。

跑自检：

```bash
node --test toolbar/test/toolbar.test.mjs
```

仓库根目录 `node --test` 跑全部模块的自检。

## 布局契约

容量式子：对按排列顺序保留的按钮，`累计宽度 + 间距 <= 可用宽度`。`layout(items, width, options)` 中每个按钮的宽度按 `item.width`（实测）> `item.widths[lang]` > 文案估算 > 图标兜底 44 > `options.itemWidth`（默认 80）解析，间距默认 `gap: 8`，折叠发生时额外计入“更多”按钮宽度（工具栏 60、底部条 56）与其前导间距。

收起规则：从完整集合开始，按重要性从低到高逐个收走，直到式子成立。重要性由使用频次决定，频次来源支持 `createUsageStats()` 统计器、`Map`、`{ id: count }` 或按钮自带的 `frequency` 字段；同频时按注册顺序靠后先收，与旧的尾部收起行为一致。展示顺序始终是注册顺序，频次只决定谁进溢出菜单，不重排可见按钮。返回值的 `collapsed` 记录实际收起序列，`visible`/`overflow` 保持注册顺序与原对象引用。

更多菜单：`layout` 返回的 `menu` 由 `buildMenu` 生成，按 `group` 聚合成分组 section，组顺序取完整配置中各组首次出现的顺序（`groupOrderOf`），与主工具栏一致；`dividerBefore` 标记分隔线，分隔线只出现在组之间。

窄屏兜底：`computeBreakpoint` 默认按最小可用宽度几何推导（4 个主操作槽位 × 96 + 4 个间距 × 8 + 更多 60 = 476），也可用 `breakpoint` 或 `minUsableWidth` 显式配置。`width < breakpoint` 时 `mode` 为 `bottom-bar`，渲染层切换底部操作条；否则为 `toolbar`。底部条对每个操作施加 48px 最小可点槽位。

键盘可达性：`createMenuController` 建模更多菜单焦点状态机——`open()` 把焦点移进第一个可用项（可指定优先项，跳过禁用项），菜单内 `Tab`/方向键在可用项间循环不跳出，`Escape`/`close()` 返回触发按钮的焦点计划。渲染层把返回的 `focusId` 写到真实元素的 `focus()` 上即可。

国际化：默认按 `zh`、`en`、`de` 三种语言取每个按钮的最大预算宽度，余量由最长语言（通常是德文）定出；传 `reserveLongest: false` 与 `lang` 可按当前语言精确计算。

## 最小示例

```js
import { layout, createUsageStats } from './src/toolbar.mjs';

const stats = createUsageStats({ save: 5000, undo: 300, copy: 200 });
const items = [
  { id: 'new', group: 'file', width: 96 },
  { id: 'save', group: 'file', width: 104 }, // 注册靠后但频次最高
  { id: 'undo', group: 'edit', width: 72 },
];
const result = layout(items, 360, { usage: stats });
// result.visible 里 save 仍然在外面；result.menu.sections 是分组后的更多菜单。
```

同一输入（含同一屏宽）重放多次，`visible`、`overflow`、`collapsed` 与 `menu` 完全一致；确定性由纯函数与固定的同频次序保证。
