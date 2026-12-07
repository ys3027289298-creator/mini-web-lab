
// 工具栏：按实测宽度计算容量、按使用频次决定收起顺序、分组更多菜单、
// 窄屏底部操作条、菜单键盘焦点管理、多语言宽度余量。
// 所有函数都是纯逻辑，尺寸以调用方传入的实测值为准；本模块不依赖 DOM。

// 按钮之间的间距，对应样式里的 gap。
export const GAP = 8;
// 缺少实测宽度时的兜底宽度，等价于旧实现里写死的 itemWidth。
export const FALLBACK_ITEM_WIDTH = 80;
// “更多”触发按钮的宽度。
export const MORE_WIDTH = 60;
// 底部操作条上“更多”按钮的宽度（图标按钮可以更窄）。
export const BOTTOM_MORE_WIDTH = 56;
// 底部操作条单个操作的最小可点宽度（触摸目标下限）。
export const MIN_TOUCH_WIDTH = 48;
// 支持的语言：中文是默认语言，英文明显更长，德文最长；余量按最长语言留。
export const DEFAULT_LANGUAGES = ['zh', 'en', 'de'];
// 断点默认值对应的几何参数：4 个主操作槽位 × 96 + 4 个间距 × 8 + 更多按钮 60 = 476。
// 可用宽度低于这个值时，顶部工具栏的溢出形态不再是最优形态，切换底部操作条。
export const DEFAULT_BREAKPOINT = minimumUsableWidth();

function positiveNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

// 文字宽度估算，只在拿不到实测宽度时兜底。
// CJK 与全角字符按 1em 计，拉丁字母按平均字宽计，再加上左右内边距与图标占位。
export function estimateLabelWidth(label, options = {}) {
  const fontSize = options.fontSize ?? 14;
  const paddingX = options.paddingX ?? 24;
  const iconWidth = options.iconWidth ?? 0;
  const iconGap = options.iconGap ?? 6;
  const text = label == null ? '' : String(label);
  let units = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0);
    const isCjk = (code >= 0x2e80 && code <= 0x9fff)
      || (code >= 0xf900 && code <= 0xfaff)
      || (code >= 0x3000 && code <= 0x303f)
      || (code >= 0xff00 && code <= 0xffef);
    if (isCjk) units += 1;
    else if (ch === ' ') units += 0.28;
    else if (ch >= '0' && ch <= '9') units += 0.55;
    else if (ch >= 'A' && ch <= 'Z') units += 0.62;
    else units += 0.52;
  }
  const hasIcon = options.hasIcon ?? iconWidth > 0;
  const iconPart = hasIcon && iconWidth > 0 ? iconWidth + (text.length > 0 ? iconGap : 0) : 0;
  return Math.ceil(units * fontSize + paddingX + iconPart);
}

function pickLabel(item, lang) {
  if (lang && item.labels && item.labels[lang] != null) return item.labels[lang];
  if (lang && item.i18n && item.i18n[lang] != null) return item.i18n[lang];
  return item.label ?? item.text ?? item.title;
}

// 解析单个按钮参与布局的宽度。
// 优先级：DOM 实测宽度 > 按语言给出的实测宽度表 > 文案估算 > 图标兜底 > 全局兜底值。
export function resolveWidth(item, options = {}) {
  if (item == null) return options.itemWidth ?? FALLBACK_ITEM_WIDTH;
  const measured = positiveNumber(item.width ?? item.measuredWidth ?? item.outerWidth ?? item.widthPx ?? item.w);
  if (measured != null) return measured;
  const lang = options.lang;
  const perLang = positiveNumber(item.widths?.[lang] ?? item.measuredWidths?.[lang]);
  if (perLang != null) return perLang;
  const label = pickLabel(item, lang);
  const isIcon = item.icon === true || item.iconOnly === true;
  if (label != null && String(label).length > 0) {
    return estimateLabelWidth(label, {
      fontSize: options.fontSize ?? item.fontSize,
      paddingX: options.paddingX ?? item.paddingX,
      iconWidth: options.iconWidth ?? (isIcon ? options.iconSize ?? 44 : 0),
      hasIcon: options.hasIcon ?? isIcon,
      iconGap: options.iconGap,
    });
  }
  if (isIcon) return options.iconWidth ?? options.iconSize ?? 44;
  return options.itemWidth ?? FALLBACK_ITEM_WIDTH;
}

// 多语言余量：取所有支持语言里预算宽度最大的那个，余量由最长语言定出。
// 已经是实测宽度的按钮直接以实测值为准，余量只作用在估算宽度上。
export function widestLanguageWidth(item, options = {}) {
  const languages = options.languages ?? DEFAULT_LANGUAGES;
  let width = 0;
  let lang = null;
  for (const language of languages) {
    const w = resolveWidth(item, { ...options, lang: language });
    if (w > width) {
      width = w;
      lang = language;
    }
  }
  const measured = positiveNumber(item.width ?? item.measuredWidth ?? item.outerWidth ?? item.w);
  if (measured != null && measured > width) return { width: measured, lang: options.lang ?? 'measured' };
  return { width, lang };
}

// 布局使用的单按钮宽度：默认按最长语言留余量；reserveLongest 为 false 时按指定语言精确计算。
export function budgetWidth(item, options = {}) {
  if (options.reserveLongest === false) return resolveWidth(item, options);
  return widestLanguageWidth(item, options).width;
}

// 一组按排列顺序放好的按钮占用的总宽度：
// 累计宽度加上相邻按钮之间的间距。withMore 为 true 时再计入“更多”按钮和它前面的间距。
export function totalWidth(items, options = {}) {
  const gap = options.gap ?? GAP;
  const widthOf = options.widthOf ?? ((it) => budgetWidth(it, options));
  let total = 0;
  for (let i = 0; i < items.length; i += 1) {
    total += widthOf(items[i]);
    if (i < items.length - 1) total += gap;
  }
  if (options.withMore) total += gap + (options.moreWidth ?? MORE_WIDTH);
  return total;
}

// 容量式子的直接实现：对给定顺序逐个累加，
// 满足“累计宽度 + 间距 <= 可用宽度”的最大前缀数量。
// reserveWidth 用于预留“更多”按钮及其间距（折叠发生时触发按钮一定占位）。
export function fittingCount(items, availableWidth, options = {}) {
  const gap = options.gap ?? GAP;
  const reserveWidth = options.reserveWidth ?? 0;
  const widthOf = options.widthOf ?? ((it) => budgetWidth(it, options));
  const budget = availableWidth - reserveWidth;
  let used = 0;
  let count = 0;
  for (const it of items) {
    const step = widthOf(it) + (count > 0 ? gap : 0);
    if (used + step > budget) break;
    used += step;
    count += 1;
  }
  return count;
}

// 禁用：禁用项仍然占位，不能因为禁用就重新排布导致位置跳动
export function render(items) {
  return items.map((it) => ({ ...it, disabled: !!it.disabled, tabIndex: it.disabled ? -1 : 0 }));
}

// 键盘：方向键在可用项之间移动，跳过禁用项
export function next(items, current, dir) {
  const enabled = items.map((it, i) => ({ it, i })).filter((x) => !x.it.disabled);
  if (!enabled.length) return -1;
  const pos = enabled.findIndex((x) => x.i === current);
  if (pos < 0) return enabled[0].i;
  const nextPos = (pos + dir + enabled.length) % enabled.length;
  return enabled[nextPos].i;
}

// ===== 使用频次与重要性 =====

// 频次统计：运营配置里没有优先级字段时，重要性只能从真实使用频次得到。
// 用法：const stats = createUsageStats(); stats.record('save', 1200);
export function createUsageStats(initial = {}) {
  const counts = new Map(Object.entries(initial).map(([id, n]) => [String(id), Number(n) || 0]));
  return {
    record(id, n = 1) {
      if (id == null) throw new TypeError('usage record: id 不能为空');
      const add = Number(n);
      if (!Number.isFinite(add) || add < 0) throw new RangeError('usage record: 频次增量必须是非负数字');
      const key = String(id);
      const nextCount = (counts.get(key) ?? 0) + add;
      counts.set(key, nextCount);
      return nextCount;
    },
    recordBatch(entries) {
      for (const entry of entries) {
        if (Array.isArray(entry)) this.record(entry[0], entry[1] ?? 1);
        else this.record(entry.id, entry.count ?? entry.n ?? 1);
      }
    },
    count(id) {
      return counts.get(String(id)) ?? 0;
    },
    counts() {
      return Object.fromEntries(counts);
    },
    reset() {
      counts.clear();
    },
    get size() {
      return counts.size;
    },
  };
}

// 取一个按钮的使用频次：按钮自带的统计字段优先，其次是外部频次表（统计器、Map 或普通对象）。
// 任何来源都拿不到时返回 0，此时所有按钮同权，收起顺序退回注册顺序的尾部优先。
export function usageCount(item, stats = null) {
  if (item == null) return 0;
  const direct = item.frequency ?? item.usageCount ?? item.count ?? item.usage;
  if (typeof direct === 'number' && Number.isFinite(direct)) return Math.max(0, direct);
  if (stats) {
    if (typeof stats.count === 'function') return Math.max(0, Number(stats.count(item.id)) || 0);
    if (stats instanceof Map) return Math.max(0, Number(stats.get(String(item.id))) || 0);
    if (typeof stats === 'object') return Math.max(0, Number(stats[item.id]) || 0);
  }
  return 0;
}

// 重要性排名：频次高的在前；频次相同按注册下标升序，保证结果稳定可重放。
// 这张排名只用于决定“谁先被收走”和底部条选哪些操作，不用于重排工具栏展示顺序。
export function importanceRanking(items, stats = null, options = {}) {
  return items
    .map((it, index) => ({ index, id: it.id, frequency: usageCount(it, stats) }))
    .sort((a, b) => b.frequency - a.frequency || a.index - b.index);
}

// 收起候选顺序：重要性最低的最先收；同频时注册顺序靠后的先收，
// 与旧实现“从尾部开始收”在无频次数据时的行为一致。
function evictionOrder(items, stats) {
  return items
    .map((it, index) => ({ index, frequency: usageCount(it, stats) }))
    .sort((a, b) => a.frequency - b.frequency || b.index - a.index)
    .map((x) => x.index);
}

// ===== 分组与更多菜单 =====

// 组顺序取每个组在完整按钮序列中第一次出现的位置，主工具栏和更多菜单共用这张顺序表。
export function groupOrderOf(items) {
  const seen = new Set();
  const order = [];
  for (const it of items) {
    const groupId = it?.group ?? 'default';
    if (!seen.has(groupId)) {
      seen.add(groupId);
      order.push(groupId);
    }
  }
  return order;
}

// 分组：组之间要有分隔，但折叠的时候分隔不能落在第一项
export function groups(items) {
  const out = [];
  for (const it of items) {
    if (!out.length || out[out.length - 1].id !== it.group) out.push({ id: it.group, items: [] });
    out[out.length - 1].items.push(it);
  }
  return out;
}

// 更多菜单分组：同一组的按钮聚合到同一个 section，组顺序与主工具栏一致，组内保持注册顺序。
// groupOrder 应由完整按钮序列算出（见 groupOrderOf），避免某组的首个按钮留在工具栏时菜单里组序错位。
export function menuGroups(overflowItems, options = {}) {
  const groupOrder = Array.isArray(options.groupOrder) && options.groupOrder.length
    ? options.groupOrder
    : groupOrderOf(overflowItems);
  const rank = new Map(groupOrder.map((groupId, i) => [groupId, i]));
  const labels = options.groupLabels ?? {};
  const sections = new Map();
  for (const it of overflowItems) {
    const groupId = it.group ?? 'default';
    if (!sections.has(groupId)) {
      sections.set(groupId, { id: groupId, label: labels[groupId] ?? it.groupLabel ?? groupId, items: [] });
    }
    sections.get(groupId).items.push(it);
  }
  return [...sections.values()].sort(
    (a, b) => (rank.has(a.id) ? rank.get(a.id) : Number.MAX_SAFE_INTEGER)
      - (rank.has(b.id) ? rank.get(b.id) : Number.MAX_SAFE_INTEGER),
  );
}

// 菜单的完整结构：sections 带 dividerBefore 标记，分隔线只出现在组与组之间。
export function buildMenu(overflowItems, allItems = overflowItems, options = {}) {
  const groupOrder = options.groupOrder ?? groupOrderOf(allItems);
  const sections = menuGroups(overflowItems, { ...options, groupOrder }).map((section, i) => ({
    ...section,
    dividerBefore: i > 0,
  }));
  return {
    groupOrder,
    sections,
    items: sections.flatMap((section) => section.items),
  };
}

// ===== 断点与窄屏形态 =====

// 最小可用宽度：一行至少放得下 essentialCount 个主操作槽位和一个更多按钮。
// 槽位宽度取主操作的最小可用宽度（带两个汉字标签的按钮实测约 88–104px），
// 所以断点是从按钮尺寸算出来的，而不是与配置无关的魔法数字。
export function minimumUsableWidth(options = {}) {
  const essentialCount = options.essentialCount ?? 4;
  const minActionWidth = options.minActionWidth ?? 96;
  const gap = options.gap ?? GAP;
  const moreWidth = options.moreWidth ?? MORE_WIDTH;
  return essentialCount * minActionWidth + essentialCount * gap + moreWidth;
}

// 断点位置：显式配置的 breakpoint / minUsableWidth 优先，否则按最小可用宽度计算。
export function computeBreakpoint(options = {}) {
  const explicit = positiveNumber(options.breakpoint ?? options.minUsableWidth);
  if (explicit != null) return explicit;
  return minimumUsableWidth(options);
}

// 按可用宽度判定形态：低于断点进入底部操作条，否则使用顶部工具栏加溢出菜单。
export function resolveMode(width, options = {}) {
  const breakpoint = computeBreakpoint(options);
  return { mode: width < breakpoint ? 'bottom-bar' : 'toolbar', breakpoint };
}

// ===== 核心布局 =====

// 输入：
//   items   运营后台配置的按钮数组，按注册顺序排列；支持字段：
//             id、label/text、group、disabled、icon/iconOnly、
//             width/measuredWidth（实测宽度，优先）、widths（按语言实测宽度表）、
//             labels/i18n（多语言文案）、frequency/count/usage（自带频次）
//   width   工具栏行的可用宽度（像素，与宽度式子同一坐标系）
//   options.gap            间距，默认 8
//   options.moreWidth      更多按钮宽度，工具栏默认 60、底部条默认 56
//   options.itemWidth      无宽度信息时的兜底宽度，默认 80（旧行为）
//   options.usage          频次来源：createUsageStats 实例 / Map / { id: count }
//   options.frequencies    同上的普通对象写法
//   options.languages      多语言余量覆盖的语言表，默认 zh/en/de
//   options.reserveLongest 默认 true，按最长语言留宽度余量；false 时按 options.lang 精确计算
//   options.breakpoint     显式断点；默认由 minimumUsableWidth 算出 476
//   options.mode           强制形态（测试或外部响应式容器使用）
//   options.groupLabels    菜单分组标题映射
// 返回 visible/overflow 保持注册顺序与原对象引用；collapsed 记录实际收起顺序；
// menu 是分组后的更多菜单结构。整个函数无随机、无时间依赖，同一输入重放结果完全一致。
export function layout(items, width, options = {}) {
  if (!Array.isArray(items)) throw new TypeError('layout: items 必须是数组');
  const available = Number(width);
  if (!Number.isFinite(available) || available < 0) throw new RangeError('layout: width 必须是非负数字');

  const stats = options.usage ?? options.frequencies ?? options.usageStats ?? null;
  const modeInfo = options.mode
    ? { mode: options.mode, breakpoint: computeBreakpoint(options) }
    : resolveMode(available, options);
  const mode = modeInfo.mode;
  const breakpoint = modeInfo.breakpoint;

  const gap = options.gap ?? GAP;
  const moreWidth = options.moreWidth ?? (mode === 'bottom-bar' ? BOTTOM_MORE_WIDTH : MORE_WIDTH);
  // 底部操作条给每个操作一个最小可点槽位，纯图标按钮不会被算得过窄。
  const minSlot = mode === 'bottom-bar' ? (options.minActionWidth ?? MIN_TOUCH_WIDTH) : 0;
  const measure = (it) => {
    const w = budgetWidth(it, options);
    return minSlot > 0 ? Math.max(w, minSlot) : w;
  };
  const rowCost = (kept) => totalWidth(
    [...kept].sort((a, b) => a - b).map((i) => items[i]),
    {
      gap,
      withMore: kept.size < items.length,
      moreWidth,
      widthOf: measure,
    },
  );

  // 从完整集合开始，按重要性从低到高逐个收走，直到累计宽度加间距不超过可用宽度。
  const kept = new Set(items.map((_, i) => i));
  const collapsed = [];
  for (const index of evictionOrder(items, stats)) {
    if (rowCost(kept) <= available) break;
    // 至少保留一个操作：重要性最高的按钮永远留在行内，极端窄宽下也不把整行收空。
    if (kept.size <= 1) break;
    kept.delete(index);
    collapsed.push({
      index,
      id: items[index]?.id,
      frequency: usageCount(items[index], stats),
    });
  }

  const visibleIndices = [...kept].sort((a, b) => a - b);
  const overflowIndices = items.map((_, i) => i).filter((i) => !kept.has(i));
  const visible = visibleIndices.map((i) => items[i]);
  const overflow = overflowIndices.map((i) => items[i]);
  const menu = buildMenu(overflow, items, {
    groupLabels: options.groupLabels,
    groupOrder: options.groupOrder,
  });
  const usedWidth = rowCost(kept);

  return {
    mode,
    breakpoint,
    width: available,
    availableWidth: available,
    gap,
    moreWidth,
    visible,
    overflow,
    needMore: overflow.length > 0,
    menu,
    collapsed,
    usedWidth,
    withinBudget: usedWidth <= available,
  };
}

// ===== 更多菜单的键盘焦点 =====

// 菜单打开时把焦点移进菜单：落到第一个可用项；
// 有 currentIndex / preferredId 时优先落到对应项，禁用项跳过。
export function focusMenuEntry(menuItems, options = {}) {
  const { preferredId = null, currentIndex = null } = options;
  const enabled = [];
  menuItems.forEach((it, index) => {
    if (it && !it.disabled) enabled.push({ it, index });
  });
  if (!enabled.length) return { focusIndex: -1, focusId: null, moved: false };
  let target = enabled[0];
  if (currentIndex !== null && currentIndex >= 0) {
    const hit = enabled.find((x) => x.index === currentIndex);
    if (hit) target = hit;
  } else if (preferredId != null) {
    const hit = enabled.find((x) => x.it.id === preferredId);
    if (hit) target = hit;
  }
  return { focusIndex: target.index, focusId: target.it.id, moved: true };
}

// 菜单关闭时焦点回到触发按钮，键盘用户不会在关闭后迷失在页面里。
export function focusTrigger(trigger) {
  if (trigger == null) return { focusId: null, restore: false };
  const id = typeof trigger === 'object' ? (trigger.id ?? trigger.triggerId ?? null) : trigger;
  return { focusId: id ?? null, restore: id != null };
}

// 菜单内的方向键 / Tab 移动，语义复用 next：在可用项之间循环并跳过禁用项。
export function moveMenuFocus(menuItems, currentIndex, direction) {
  return next(menuItems, currentIndex, direction);
}

// 更多菜单的焦点控制器：纯状态机，渲染层把返回的 focusId 写到真实 DOM 的 focus() 上。
// 打开 -> 焦点进入菜单；菜单内 Tab/方向键循环不跳出；关闭/Escape -> 焦点回到触发按钮。
export function createMenuController({ items = [], trigger = 'more', onFocus = null } = {}) {
  let menuItems = Array.isArray(items) ? items : [];
  let open = false;
  let focusIndex = -1;

  const emit = (plan) => {
    if (typeof onFocus === 'function') onFocus(plan);
    return plan;
  };

  return {
    setItems(nextItems) {
      menuItems = Array.isArray(nextItems) ? nextItems : [];
      if (open) {
        const target = focusMenuEntry(menuItems, { currentIndex: focusIndex });
        focusIndex = target.focusIndex;
      }
    },
    get isOpen() {
      return open;
    },
    get focusIndex() {
      return focusIndex;
    },
    get focusId() {
      return focusIndex >= 0 ? (menuItems[focusIndex]?.id ?? null) : null;
    },
    open(preferredId) {
      open = true;
      const target = focusMenuEntry(menuItems, {
        preferredId: preferredId ?? null,
        currentIndex: focusIndex >= 0 ? focusIndex : null,
      });
      focusIndex = target.focusIndex;
      return emit({ type: 'open', ...target });
    },
    close() {
      open = false;
      focusIndex = -1;
      return emit({ type: 'close', ...focusTrigger(trigger) });
    },
    move(direction) {
      if (!open) return { type: 'move', focusIndex: -1, focusId: null };
      focusIndex = next(menuItems, focusIndex, direction);
      return emit({ type: 'move', focusIndex, focusId: menuItems[focusIndex]?.id ?? null });
    },
    tab(shiftKey = false) {
      return this.move(shiftKey ? -1 : 1);
    },
    // 把键盘事件翻译成焦点动作；返回 null 表示该按键不由菜单接管。
    handleKey(key, modifiers = {}) {
      if (!open) return null;
      if (key === 'Escape') return { action: 'close', ...this.close() };
      if (key === 'Tab') return { action: 'tab', preventDefault: true, ...this.tab(!!modifiers.shiftKey) };
      if (key === 'ArrowDown') return { action: 'move', ...this.move(1) };
      if (key === 'ArrowUp') return { action: 'move', ...this.move(-1) };
      if (key === 'Home' || key === 'End') {
        const enabled = menuItems.map((it, index) => ({ it, index })).filter((x) => !x.it.disabled);
        if (!enabled.length) return { action: key, focusIndex: -1, focusId: null };
        const target = key === 'Home' ? enabled[0] : enabled[enabled.length - 1];
        focusIndex = target.index;
        return emit({ action: key, focusIndex, focusId: target.it.id });
      }
      return null;
    },
  };
}
