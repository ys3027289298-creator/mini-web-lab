
// 进度对齐：前端显示的步骤号必须等于服务端存的那一列
export function invariant({ displayed, stored }) {
  return { aligned: displayed === stored, skew: displayed - stored };
}

// 回退：只改前端页面状态不够，必须把写入一起返回，让服务端进度同步退回去
// 写入随结果走，调用方拿不到 write 就提交不了，漏发只能是有意为之
export function back({ displayed, stored }, toStep) {
  if (!Number.isInteger(toStep) || toStep < 0 || toStep >= displayed) {
    return { ok: false, reason: "out_of_range", displayed, stored, write: null };
  }
  return { ok: true, displayed: toStep, stored: toStep, write: { step: toStep } };
}

// 提交：两边不对齐一律拒，按旧步骤收就是重复单的来源
export function submit({ displayed, stored, payload = {} }) {
  if (displayed !== stored) {
    return {
      ok: false,
      reason: "skew",
      expectedStep: stored,
      displayedStep: displayed,
      record: null,
    };
  }
  return { ok: true, record: { step: displayed, ...payload } };
}

// 对齐：不一致时以服务端为准，前端显示拉回服务端那一列
export function resync(stored, displayed) {
  return { displayed: stored, changed: stored !== displayed };
}
