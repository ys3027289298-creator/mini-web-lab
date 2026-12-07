
// 表单字段：标签、校验、错误提示、必填
export function validate(field, value) {
  const errors = [];
  if (field.required && (value === "" || value === null || value === undefined)) {
    errors.push({ code: "required" });
  } else if (value !== "" && value !== null && value !== undefined) {
    if (field.maxLength && String(value).length > field.maxLength) errors.push({ code: "too_long", max: field.maxLength });
    if (field.pattern && !new RegExp(field.pattern).test(String(value))) errors.push({ code: "pattern" });
  }
  return { ok: errors.length === 0, errors };
}

// 提示：错误出现时机在失焦之后，边输边报会让用户还没打完就看到红
export function shouldShowError(touched, error) {
  return { show: !!touched && !!error };
}

// 关联：字段的提示要和输入通过 id 关联，否则读屏读不到
export function aria(field, error) {
  return {
    "aria-invalid": String(!!error),
    "aria-describedby": error ? field.id + "-error" : field.hint ? field.id + "-hint" : null,
    "aria-required": String(!!field.required),
  };
}

// 计数：有长度限制时要显示剩余字数，只在接近上限时显示
export function counter(value, max, { showAt = 0.8 } = {}) {
  const used = String(value ?? "").length;
  const near = max > 0 && used >= max * showAt;
  return { used, max, left: Math.max(0, max - used), show: near };
}
