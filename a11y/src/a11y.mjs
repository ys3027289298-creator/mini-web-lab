
// 可访问性：焦点顺序、ARIA 属性、键盘导航
export function tabbable(nodes) {
  return nodes
    .filter((n) => !n.disabled && n.tabIndex >= 0 && n.visible !== false)
    .sort((a, b) => a.tabIndex - b.tabIndex || (a.order ?? 0) - (b.order ?? 0));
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

// 焦点陷阱：模态框内不许 Tab 出去；Shift+Tab 同样回绕
export function trapFocus(list, current, reverse = false) {
  return nextFocus(list, current, reverse, { wrap: true });
}

// —— 焦点管理：打开时移入弹窗，关闭时还回原处 ——
export function firstFocusable(nodes = []) {
  return tabbable(nodes)[0] ?? null;
}

// 适配器模式，便于测试与不同 DOM 实现：
// getActive() 取打开前焦点；setFocus(el) 聚焦；focusables() 弹窗内候选；
// dialog 是没有任何可聚焦元素时的兜底容器（通常 tabIndex=-1）；
// isUsable(el) 判断旧焦点是否还在 DOM 上；fallback 是旧焦点失效时的回退。
export function createFocusManager({
  getActive,
  setFocus,
  focusables,
  dialog = null,
  isUsable = () => true,
  fallback = null,
} = {}) {
  let saved = null;
  let open = false;
  const usable = (el) => el != null && isUsable(el);

  return {
    get isOpen() {
      return open;
    },
    get saved() {
      return saved;
    },
    open() {
      if (open) return null; // 重复打开不能覆盖原焦点
      open = true;
      const active = getActive?.() ?? null;
      saved = usable(active) ? active : null;
      const first = firstFocusable(focusables?.() ?? []);
      const target = first ?? (usable(dialog) ? dialog : null);
      if (target) setFocus(target);
      return target;
    },
    close() {
      if (!open) return null; // 重复关闭不能再次改焦点
      open = false;
      const target = usable(saved) ? saved : fallback;
      saved = null;
      if (target) setFocus(target);
      return target;
    },
  };
}

// —— 错误提示：文字 + aria-describedby，不能只改颜色 ——
const idList = (v) => (Array.isArray(v) ? v : String(v ?? '').split(/\s+/)).map(String).filter(Boolean);

export function mergeDescribedBy(...values) {
  const out = [];
  for (const v of values) {
    for (const id of idList(v)) if (!out.includes(id)) out.push(id); // 去重且保持声明顺序
  }
  return out.join(' ');
}

// 返回输入框要贴的 attrs 和要渲染的消息节点；error 为空时消息节点撤掉。
export function fieldError({ id, error, describedBy = '', errorId = `${id}-error` }) {
  const base = mergeDescribedBy(describedBy)
    .split(' ')
    .filter((x) => x && x !== errorId)
    .join(' ');
  if (!error) {
    return {
      attrs: base ? { 'aria-describedby': base } : {},
      message: null,
    };
  }
  return {
    attrs: {
      'aria-invalid': 'true',
      'aria-describedby': mergeDescribedBy(base, errorId),
    },
    // role=alert 让读屏器在消息出现时立即播报
    message: { id: errorId, text: String(error), role: 'alert' },
  };
}

// 错误提示覆盖率：带 errorId 关联的输入框 / 总输入框
export function errorCoverage(fields = []) {
  if (!fields.length) return 1;
  const covered = fields.filter((f) => {
    const ids = idList(f.describedBy ?? f.attrs?.['aria-describedby']);
    return f.errorId != null && ids.includes(String(f.errorId));
  });
  return covered.length / fields.length;
}

// —— 自定义下拉：键盘映射 + role/aria-expanded ——
const optionLabel = (o) => (typeof o === 'string' ? o : String(o?.label ?? o?.value ?? ''));

export function createCombobox({ id = 'combobox', options = [], wrap = true, onSelect, onOpenChange } = {}) {
  const listboxId = `${id}-listbox`;
  const optionId = (i) => `${id}-option-${i}`;
  let open = false;
  let active = -1;
  let selected = -1;
  const count = () => options.length;
  const clamp = (i) => Math.max(0, Math.min(count() - 1, i));

  function setOpen(next) {
    if (next === open) return;
    open = next;
    if (!open) active = -1;
    onOpenChange?.(open);
  }

  function move(delta) {
    if (!count()) return;
    if (!open) {
      setOpen(true);
      active = delta > 0 ? 0 : count() - 1;
      return;
    }
    if (wrap) active = (active + delta + count()) % count();
    else active = clamp(active < 0 ? (delta > 0 ? 0 : count() - 1) : active + delta);
  }

  function select(i = active) {
    if (i < 0 || i >= count()) return null;
    selected = i;
    setOpen(false);
    onSelect?.(options[i], i);
    return options[i];
  }

  function typeahead(ch) {
    if (!count()) return null;
    const start = open && active >= 0 ? active + 1 : 0;
    for (let n = 0; n < count(); n++) {
      const i = (start + n) % count();
      if (optionLabel(options[i]).toLowerCase().startsWith(ch.toLowerCase())) {
        setOpen(true);
        active = i;
        return i;
      }
    }
    return null;
  }

  return {
    get isOpen() { return open; },
    get activeIndex() { return active; },
    get selectedIndex() { return selected; },
    listboxId,
    optionId,
    attrs() {
      const a = {
        role: 'combobox',
        'aria-expanded': open ? 'true' : 'false',
        'aria-controls': listboxId,
        'aria-haspopup': 'listbox',
      };
      if (open && active >= 0) a['aria-activedescendant'] = optionId(active);
      return a;
    },
    optionAttrs(i) {
      const a = { role: 'option', id: optionId(i), 'aria-selected': String(i === selected) };
      if (!open || i === active) a['data-active'] = '';
      return a;
    },
    open() {
      setOpen(true);
      if (active < 0 && count()) active = selected >= 0 ? selected : 0;
      return active;
    },
    close() {
      setOpen(false);
    },
    select,
    keydown(key) {
      const k = typeof key === 'string' ? key : key?.key;
      const result = (extra = {}) => ({ handled: true, preventDefault: true, activeIndex: active, ...extra });
      switch (k) {
        case 'ArrowDown':
        case 'ArrowUp': {
          const wasOpen = open;
          move(k === 'ArrowDown' ? 1 : -1);
          return result({ action: wasOpen ? 'move' : 'open' });
        }
        case 'Home':
          if (!open) return { handled: false, preventDefault: false, activeIndex: active };
          active = 0;
          return result({ action: 'move' });
        case 'End':
          if (!open) return { handled: false, preventDefault: false, activeIndex: active };
          active = count() - 1;
          return result({ action: 'move' });
        case 'Enter': {
          if (!open) {
            this.open();
            return result({ action: count() ? 'open' : 'noop' });
          }
          if (active < 0) return result({ action: 'noop' });
          const option = select();
          return result({ action: 'select', option, selectedIndex: selected });
        }
        case 'Escape':
          if (!open) return { handled: false, preventDefault: false, activeIndex: active };
          setOpen(false);
          return result({ action: 'close' });
        case 'Tab':
          // 不拦截 Tab，焦点自然离开；只把展开状态收起来
          if (open) {
            setOpen(false);
            return { handled: true, preventDefault: false, activeIndex: active, action: 'close' };
          }
          return { handled: false, preventDefault: false, activeIndex: active };
        case ' ':
          if (open) return { handled: false, preventDefault: false, activeIndex: active };
          this.open();
          return result({ action: count() ? 'open' : 'noop' });
        default: {
          if (typeof k === 'string' && k.length === 1) {
            const i = typeahead(k);
            if (i != null) return result({ action: 'move', activeIndex: i });
          }
          return { handled: false, preventDefault: false, activeIndex: active };
        }
      }
    },
  };
}

// —— 审计扫描：快照进、清单出，两次结果必须一致 ——
// 要求键：自定义下拉缺任何一个都会让纯键盘用户进不去或退不出
const REQUIRED_KEYS = ['ArrowDown', 'ArrowUp', 'Enter', 'Escape', 'Tab'];
const NATIVE_INTERACTIVE = new Set(['button', 'input', 'select', 'textarea', 'a']);

export const KEYBOARD_GAP = 'keyboard-gap';
export const ERROR_TEXT_GAP = 'error-text-gap';
export const ERROR_DESC_GAP = 'error-desc-gap';
export const FOCUS_RESTORE_GAP = 'focus-restore-gap';
export const FOCUS_ENTER_GAP = 'focus-enter-gap';
export const ARIA_STATE_GAP = 'aria-state-gap';
export const TABINDEX_INFLATION = 'tabindex-inflation';

const severityOf = {
  [FOCUS_ENTER_GAP]: 3,
  [FOCUS_RESTORE_GAP]: 2,
  [KEYBOARD_GAP]: 3,
  [ERROR_TEXT_GAP]: 2,
  [ERROR_DESC_GAP]: 1,
  [ARIA_STATE_GAP]: 2,
  [TABINDEX_INFLATION]: 2,
};

export function widgetKeyboardAttrs(widget) {
  const native = NATIVE_INTERACTIVE.has(widget?.tag);
  // 原生控件的 Tab/回车等行为由浏览器保证，不需要手写键盘映射
  const keys = new Set(widget?.keys ?? []);
  const missingKeys = native ? [] : REQUIRED_KEYS.filter((k) => !keys.has(k));
  const reachable = (native || (widget?.tabIndex ?? -1) >= 0) && !widget?.disabled;
  return { missingKeys, reachable };
}

// 应可达的元素：原生可交互元素，或声明了交互 role 的自定义元素；
// 带 aria-expanded/aria-haspopup 的 div 即使漏了 role，也按“本应是下拉”处理
export function isInteractiveElement(widget) {
  if (widget?.interactive === true) return true;
  if (NATIVE_INTERACTIVE.has(widget?.tag)) return true;
  const a = widget?.attrs ?? {};
  if (a['aria-expanded'] !== undefined || a['aria-haspopup'] !== undefined) return true;
  return Boolean(widget?.role && !['presentation', 'none'].includes(widget.role));
}

export function auditPage(page = {}) {
  const violations = [];
  const add = (code, id, detail) => violations.push({ code, id: String(id), severity: severityOf[code] ?? 1, detail });

  const dialogs = page.dialogs ?? [];
  const fields = page.fields ?? [];
  const widgets = page.widgets ?? [];

  let opens = 0;
  let correctReturns = 0;
  for (const d of dialogs) {
    const n = Math.max(0, d.opens ?? (d.opened === false ? 0 : 1));
    const returns = Math.max(0, d.correctReturns ?? d.returns ?? (d.restoresFocus === false ? 0 : n));
    opens += n;
    correctReturns += Math.min(n, returns);
    if (d.focusInside === false || d.focusEntered === false) add(FOCUS_ENTER_GAP, d.id, '打开时焦点未移入弹窗');
    if (n - Math.min(n, returns) > 0) add(FOCUS_RESTORE_GAP, d.id, '关闭后焦点未还回原处');
  }

  let covered = 0;
  for (const f of fields) {
    const ids = idList(f.describedBy ?? f.attrs?.['aria-describedby']);
    const hasText = f.error != null && String(f.error).trim() !== '';
    const linked = f.errorId != null && ids.includes(String(f.errorId));
    if (!hasText) add(ERROR_TEXT_GAP, f.id, '错误只有颜色变化，没有文字提示');
    if (!linked) add(ERROR_DESC_GAP, f.id, '错误消息未通过 aria-describedby 关联');
    if (linked) covered++;
  }

  const interactive = widgets.filter((w) => isInteractiveElement(w));
  const reachableCount = interactive.filter((w) => widgetKeyboardAttrs(w).reachable).length;
  for (const w of interactive) {
    const { missingKeys } = widgetKeyboardAttrs(w);
    if (missingKeys.length) add(KEYBOARD_GAP, w.id, `缺键盘映射: ${missingKeys.join(', ')}`);
    if (!w.role && !NATIVE_INTERACTIVE.has(w.tag)) add(ARIA_STATE_GAP, w.id, '缺少 role');
    if ((w.role === 'combobox' || w.role === 'listbox') && w.attrs?.['aria-expanded'] === undefined) {
      add(ARIA_STATE_GAP, w.id, '缺 aria-expanded');
    }
  }

  // 反例防护：凡是靠给静态元素硬加 tabindex=0 冒充“可聚焦”，扫描里要现形
  for (const w of widgets) {
    if (!isInteractiveElement(w) && (w.tabIndex ?? -1) >= 0) {
      add(TABINDEX_INFLATION, w.id, '非交互元素被硬塞进 Tab 序列');
    }
  }

  // 排序固定：先按代码再按 id，不含时间/随机数，保证同一快照同一清单
  violations.sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const ratio = (a, b) => (b === 0 ? 1 : a / b);
  const rates = {
    keyboard: ratio(reachableCount, interactive.length),
    errorCoverage: ratio(covered, fields.length),
    focus: ratio(correctReturns, opens),
  };
  return { violations, rates };
}

// 达标线由产品定，不写死在代码里；低于线即视为有漏
export function meetsThreshold(rate, threshold = 1) {
  return rate >= threshold - 1e-9;
}

export function failingMetrics(rates, thresholds = {}) {
  return ['keyboard', 'errorCoverage', 'focus'].filter(
    (k) => !meetsThreshold(rates[k], thresholds[k] ?? 1)
  );
}

// 优先级 = 受影响的用户比例 × 不可用的严重程度；不按扣分排
export function repairPriority({ affectedShare, severity }) {
  return affectedShare * severity;
}

export function rankRepairs(items = []) {
  return [...items]
    .map((x) => ({ ...x, priority: repairPriority(x) }))
    .sort((a, b) => b.priority - a.priority || String(a.id).localeCompare(String(b.id)));
}

// 两种改造方式对照：补 role/事件 vs 换原生元素。
// 排序看两项：要改的选择器数量、漏检风险；都小者优先。
export function compareRemediations(candidates = []) {
  return [...candidates].sort(
    (a, b) => (a.selectors ?? 0) - (b.selectors ?? 0) || (a.missRisk ?? 0) - (b.missRisk ?? 0) || String(a.id).localeCompare(String(b.id))
  );
}
