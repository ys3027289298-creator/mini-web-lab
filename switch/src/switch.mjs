
// 开关：切换、受控、加载态、键盘
export function toggle(state, { disabled, loading } = {}) {
  if (disabled || loading) return { changed: false, value: state.value, reason: disabled ? "disabled" : "loading" };
  return { changed: true, value: !state.value };
}

// 受控：受控组件的值由外部给，内部不能自己改，否则会和服务端不同步
export function resolve(props) {
  return props.value !== undefined ? { value: props.value, controlled: true } : { value: props.defaultValue ?? false, controlled: false };
}

// 键盘：空格和回车都能切换，方向键不切换
export function keyAction(key) {
  return [" ", "Enter", "Spacebar"].includes(key) ? { toggle: true } : { toggle: false };
}

// 确认：危险的开关打开之前要确认，确认的形态由危险程度定出
export function needsConfirm(label, { dangerous = [] } = {}) {
  return dangerous.includes(label) ? { confirm: true, label } : { confirm: false };
}
