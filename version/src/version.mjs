
// 版本号：读到的版本带在提交里，服务端当前版本变了就拒
export function submit(record, { version, values = {} } = {}) {
  if (version !== record.version) {
    return {
      ok: false,
      reason: "conflict",
      current: { id: record.id, version: record.version, step: record.step, at: record.at },
    };
  }
  return { ok: true, record: { ...record, ...values, version: record.version + 1 } };
}

// 说明：拒绝时要说清去看哪一份，只说“已被修改”等于没说
export function explain(current) {
  return {
    message: `申请单 ${current.id} 已在别处更新到第 ${current.step} 步（${current.at}），请打开这一份继续`,
    lookAt: { id: current.id, step: current.step, at: current.at },
  };
}

// 策略：多个标签页同时编辑时版本号假设失效，退回加锁
export function strategy({ tabs = 1 } = {}) {
  return tabs > 1
    ? { mode: "lock", reason: "multi_tab" }
    : { mode: "version", reason: "single_tab" };
}
