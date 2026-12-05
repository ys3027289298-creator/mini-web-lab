
// 焦点管理：聚焦顺序、陷阱、恢复、跳过禁用项
export function nextIndex(current, total, { backward = false, wrap = true } = {}) {
  if (total <= 0) return -1;
  let n = current + (backward ? -1 : 1);
  if (n < 0) n = wrap ? total - 1 : 0;
  if (n >= total) n = wrap ? 0 : total - 1;
  return n;
}

// 陷阱：Tab 到最后一个要回到第一个，不能跳出去
export function trap(key, current, items) {
  const usable = items.filter((x) => !x.disabled).map((x) => x.id);
  if (!usable.length) return { focus: null };
  if (key !== 'Tab') return { focus: null };
  const i = usable.indexOf(current);
  if (i < 0) return { focus: usable[0] };
  return { focus: usable[(i + (key === 'Tab' && arguments[3]?.shift ? -1 : 1) + usable.length) % usable.length] };
}

// 恢复：弹层关闭后焦点要回到打开它的元素，否则键盘用户会迷失
export function restore(opener, current) {
  if (!opener) return { target: null, reason: 'no_opener' };
  if (opener === current) return { target: null, reason: 'already_there' };
  return { target: opener };
}

// 可聚焦判定：隐藏元素和禁用元素都不该被 Tab 到
export function focusable(el) {
  if (el.disabled) return { ok: false, reason: 'disabled' };
  if (el.hidden) return { ok: false, reason: 'hidden' };
  if (el.tabIndex !== undefined && el.tabIndex < 0) return { ok: false, reason: 'negative_tabindex' };
  return { ok: true };
}
