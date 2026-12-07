
// 分步表单：步数、校验、回退、保存
export function steps(fields, perStep) {
  const out = [];
  for (let i = 0; i < fields.length; i += perStep) out.push(fields.slice(i, i + perStep));
  return out;
}

// 校验：当前步全部通过才能进入下一步
export function canNext(values, step) {
  const bad = step.filter((f) => f.required && (values[f.name] === undefined || values[f.name] === ""));
  return { ok: bad.length === 0, missing: bad.map((f) => f.name) };
}

// 回退：回退不清空已填内容，清空的判据是用户显式重置
export function back(values) {
  return { values, cleared: false };
}

// 保存：草稿按步保存，保存的粒度到步
export function saveStep(store, stepIndex, values) {
  return { ...store, [stepIndex]: { ...values } };
}
