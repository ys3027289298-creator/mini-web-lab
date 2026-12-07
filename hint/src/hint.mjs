
// 提示气泡：显示条件、延迟、避让、无障碍
export function should(trigger, ctx) {
  if (ctx.disabled) return { show: false, reason: "disabled" };
  if (trigger === "hover" && ctx.touch) return { show: false, reason: "touch" };
  if (trigger === "focus" && !ctx.focusable) return { show: false, reason: "not_focusable" };
  return { show: true };
}

// 延迟：悬停要等一下再弹，避免划过就弹
export function delay(trigger, { hover = 400, focus = 0 } = {}) {
  return trigger === "hover" ? hover : focus;
}

// 避让：气泡不能盖住触发元素本身，重合就要偏移
export function avoid(bubble, target) {
  const overlap = bubble.y < target.y + target.height && target.y < bubble.y + bubble.height;
  return { overlap, offset: overlap ? -target.height : 0 };
}

// 无障碍：气泡内容要能被读屏读到
export function aria(id, visible) {
  return { describedby: visible ? id : null, role: "tooltip" };
}
