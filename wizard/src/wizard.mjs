
// 分步表单：步数、校验、回退、保存

// 按每步字段数切分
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

// 重填开销（分钟）= 每步耗时 × 步数；一步 4 分钟、8 步就是 32 分钟
export function refillCost(stepCount, perStepMinutes) {
  return stepCount * perStepMinutes;
}

// ---- 页面级容器 --------------------------------------------------------
// 状态存在容器里而不是步内组件：切步骤会卸载重建步组件，但容器不重建。
// 判据：切换步骤前后容器是同一实例，values 原样保留。
// 前提限制：页面被系统回收时内存容器一起没，落盘要靠下面的服务端草稿。
export function createWizardContainer({ initial = {}, stepCount = 0 } = {}) {
  const values = { ...initial };
  const errors = {};
  let current = 0;
  const listeners = new Set();
  const emit = () => {
    for (const fn of listeners) fn({ current, values: { ...values }, errors: { ...errors } });
  };
  const goTo = (index) => {
    if (!Number.isInteger(index) || index < 0 || index >= stepCount) return false;
    current = index; // 只移动步骤指针，不碰 values：回退不丢数据
    emit();
    return true;
  };
  return {
    get current() { return current; },
    get values() { return { ...values }; },
    get errors() { return { ...errors }; },
    // 步组件每次挂载拿到一个新视图对象，但视图绑定同一个容器的同一份状态
    mountStep() {
      return {
        get current() { return current; },
        getValue: (name) => values[name],
        setValue: (name, v) => { values[name] = v; emit(); },
        setError: (name, msg) => { if (msg) errors[name] = msg; else delete errors[name]; emit(); },
      };
    },
    goTo,
    next: () => goTo(current + 1),
    prev: () => goTo(current - 1),
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}

// ---- 跨步依赖与重校验 --------------------------------------------------
// 依赖在字段配置里写死：dependsOn 声明本字段的校验依赖哪些上游字段。
// 构建反向清单：上游字段 -> 依赖它的字段集合，改动一个就知道要重跑谁。
export function buildDependents(fields) {
  const dependents = new Map();
  for (const f of fields) {
    for (const up of f.dependsOn ?? []) {
      if (!dependents.has(up)) dependents.set(up, new Set());
      dependents.get(up).add(f.name);
    }
  }
  return dependents;
}

// 变更一个字段，取出依赖清单里要重跑校验的字段（可跨前七步/第八步）
export function affectedFields(dependents, changed) {
  return [...(dependents.get(changed) ?? [])];
}

// 重跑指定字段的校验；validator 签名沿用 form 模块：(value, values) => 错误信息或空
export function revalidate(values, fields, names) {
  const byName = new Map(fields.map((f) => [f.name, f]));
  const errors = {};
  for (const name of names) {
    const f = byName.get(name);
    const msg = f?.validator?.(values[name], values);
    if (msg) errors[name] = msg;
  }
  return errors;
}

// 改值 + 按依赖清单重跑：第八步改的值，让前七步依赖它的校验立刻重跑，
// 不用等到提交时才报错。返回本次重跑产生的错误。
export function applyChange(container, dependents, fields, name, value) {
  const view = container.mountStep();
  view.setValue(name, value);
  const names = affectedFields(dependents, name);
  const errors = revalidate(container.values, fields, names);
  for (const n of names) view.setError(n, errors[n] ?? null);
  return errors;
}

// ---- 服务端草稿 --------------------------------------------------------
// 草稿有效期 30 天；数据库按 用户+材料编号 存一行，前端只按接口读写。
export const DRAFT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export function draftKey(userId, materialId) {
  return `draft:${userId}:${materialId}`;
}

// 打开时是否主动提示恢复：草稿更新时间晚于上次提交，且在有效期内。
// 时间戳比较即可，不需要额外状态位。
export function shouldOfferDraft({ draft, lastSubmittedAt = 0, now = Date.now(), ttlMs = DRAFT_TTL_MS }) {
  const at = typeof now === 'function' ? now() : now;
  if (!draft) return { offer: false, reason: "no_draft" };
  if (at - draft.updatedAt >= ttlMs) return { offer: false, reason: "expired" };
  if (draft.updatedAt <= lastSubmittedAt) return { offer: false, reason: "older_than_submit" };
  return { offer: true, reason: "fresh", draft };
}

// 草稿仓库：load/save 是服务端接口，注入进来；同一 用户+材料 永远只有一行（同键覆盖）
export function createDraftRepo({ load, save, now = () => Date.now(), ttlMs = DRAFT_TTL_MS }) {
  return {
    // 打开材料时主动判断要不要给恢复入口，而不是等用户重填一遍才发现有草稿
    async open(userId, materialId, lastSubmittedAt = 0) {
      const key = draftKey(userId, materialId);
      const draft = await load(key);
      const verdict = shouldOfferDraft({ draft, lastSubmittedAt, now: now(), ttlMs });
      return verdict.offer
        ? { offer: true, reason: verdict.reason, key, draft, restore: () => ({ ...draft.values }) }
        : { offer: false, reason: verdict.reason, key };
    },
    async put(userId, materialId, values) {
      const key = draftKey(userId, materialId);
      const draft = { values: { ...values }, updatedAt: now() };
      await save(key, draft);
      return draft;
    },
  };
}

// 填写事件折迭：同一份填写序列重放两次必须得到同一份草稿。
// 做不到说明合并窗口不固定——固定窗口是草稿可重放的前提。
export function foldFillEvents(base, events) {
  const values = { ...base };
  for (const ev of events) values[ev.name] = ev.value;
  return values;
}

// 固定窗口分桶：窗口长度写死、起点对齐，落在同一桶内的变更合并成一次落盘，
// 避免每次切换步骤都打一次写请求。
export function windowBucket(at, { windowMs, origin = 0 }) {
  return Math.floor((at - origin) / windowMs);
}

export function groupByWindow(events, { windowMs, origin = 0 }) {
  const buckets = new Map();
  for (const ev of events) {
    const b = windowBucket(ev.at, { windowMs, origin });
    if (!buckets.has(b)) buckets.set(b, {});
    Object.assign(buckets.get(b), { [ev.name]: ev.value });
  }
  return buckets;
}

// ---- 幂等提交 ----------------------------------------------------------
// 幂等键：用户 + 材料编号 + 版本；版本变了才算新的一次提交
export function idempotencyKey(userId, materialId, version) {
  return `${userId}:${materialId}:v${version}`;
}

// 客户端：同键的重复提交直接返回第一次的响应，不发第二次请求；
// 并发的同键请求复用同一个 in-flight Promise。
export function createIdempotentSubmitter({ send, now = () => Date.now() }) {
  const settled = new Map();
  const inflight = new Map();
  return {
    async submit({ userId, materialId, version, payload }) {
      const key = idempotencyKey(userId, materialId, version);
      if (settled.has(key)) return { ...settled.get(key), replayed: true };
      if (inflight.has(key)) return inflight.get(key);
      const task = Promise.resolve()
        .then(() => send({ key, payload, at: now() }))
        .then((res) => { settled.set(key, res); return res; })
        .finally(() => inflight.delete(key));
      inflight.set(key, task);
      return task;
    },
    has(key) { return settled.has(key); },
  };
}

// 服务端去重：超时后客户端拿不到结果必然重试，服务端凭同键返回首次响应，
// 业务处理只执行一次，六十页材料不会因为重试变成两份。
export function createIdempotentServer(handler) {
  const responses = new Map();
  let calls = 0;
  return {
    async handle(req) {
      if (responses.has(req.key)) return responses.get(req.key);
      calls++;
      const res = await handler(req);
      responses.set(req.key, res);
      return res;
    },
    get callCount() { return calls; },
  };
}
