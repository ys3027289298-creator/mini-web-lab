
// 可访问性：焦点顺序、ARIA 属性、键盘导航
export function tabbable(nodes) {
  return nodes
    .filter((n) => !n.disabled && n.tabIndex >= 0 && n.visible !== false)
    .sort((a, b) => a.tabIndex - b.tabIndex || a.order - b.order);
}

// Tab 在头尾之间循环，不能掉到浏览器地址栏
export function nextFocus(list, current, reverse = false, { wrap = true } = {}) {
  if (!list.length) return null;
  const i = list.findIndex((n) => n.id === current);
  if (i < 0) return list[reverse ? list.length - 1 : 0];
  const j = reverse ? i - 1 : i + 1;
  if (j >= 0 && j < list.length) return list[j];
  if (!wrap) return null;
  return list[reverse ? list.length - 1 : 0];
}

// 角色与必需属性：少了会让读屏器念错
const REQUIRED = {
  button: [],
  checkbox: ['aria-checked'],
  combobox: ['aria-expanded'],
  dialog: ['aria-modal'],
  tab: ['aria-selected'],
};
export function ariaIssues(node) {
  const need = REQUIRED[node.role];
  if (!need) return [];
  return need.filter((k) => node.attrs?.[k] === undefined);
}

// 焦点陷阱：模态框内不许 Tab 出去
export function trapFocus(list, current) {
  return nextFocus(list, current, false, { wrap: true });
}
