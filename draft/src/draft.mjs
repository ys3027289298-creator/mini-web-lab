
// 表单草稿：文本走 localStorage（同步、卸载时也能兜底写），附件走 IndexedDB（大容量、异步）
// 拆开存的原因：附件 base64 塞进同一条 localStorage 记录会顶爆通常 5MB 的配额，
// setItem 抛异常没人接，静默失败，刷新后半小时白填。

export const DEFAULT_QUOTA_BYTES = 5 * 1024 * 1024; // 5MiB，localStorage 常见配额
export const DEFAULT_TEXT_BYTES = 20 * 1024;       // 单条草稿文本估算 20KiB
const INDEX_KEY = 'draft:index';
const PREFIX = 'draft';

// ---------- 清理条数上界：配额 / 单条大小，再留一半余量给浏览器本身和其他站点 ----------
export function maxDraftCount({ quotaBytes = DEFAULT_QUOTA_BYTES, bytesPerDraft = DEFAULT_TEXT_BYTES } = {}) {
  return Math.max(1, Math.floor(quotaBytes / bytesPerDraft / 2));
}

// localStorage 按 UTF-16 码元计费：BMP 内一个码元 2 字节，增补平面字符（部分 emoji）占两个码元
export function textBytes(value) {
  const json = JSON.stringify(value);
  let units = 0;
  for (const ch of json) units += ch.codePointAt(0) > 0xffff ? 2 : 1;
  return units * 2;
}

// ---------- 分层：把一份表单数据拆成文本层和附件层，读回时再拼回去 ----------
const isBlobLike = (v) => (typeof Blob !== 'undefined' && v instanceof Blob)
  || (v != null && typeof v === 'object' && typeof v.arrayBuffer === 'function' && typeof v.size === 'number');

let idCounter = 0;
const defaultId = () => {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `att-${Date.now().toString(36)}-${(idCounter++).toString(36)}`;
};
const defaultTabId = () => `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

// attachmentFields 显式声明附件字段；不声明则自动识别 Blob/Blob 数组
export function splitDraft(values, attachmentFields, genId = defaultId) {
  const text = { ...values };
  const attachments = [];
  const fields = Array.isArray(attachmentFields) ? attachmentFields : Object.keys(values);
  for (const field of fields) {
    const v = values[field];
    if (v == null) continue;
    if (Array.isArray(v) && v.some(isBlobLike)) {
      text[field] = v.map((item) => {
        if (!isBlobLike(item)) return item;
        const id = genId();
        attachments.push({ id, field, blob: item });
        return id;
      });
    } else if (isBlobLike(v)) {
      const id = genId();
      attachments.push({ id, field, blob: v });
      text[field] = id;
    }
  }
  return { text, attachments };
}

// 附件按 id 对齐回原字段；附件缺失时保留 id 引用，由调用方按 missingAttachments 提示
// 深拷贝文本层：数组字段要原地替换元素，浅拷贝会改到调用方/缓存里的记录，导致二次恢复对不上 id
export function reassembleDraft(text, attachments) {
  const values = structuredClone(text);
  for (const { id, field, blob } of attachments) {
    const ref = values[field];
    if (ref === id) values[field] = blob;
    else if (Array.isArray(ref)) {
      const idx = ref.indexOf(id);
      if (idx !== -1) ref[idx] = blob;
    }
  }
  return values;
}

// ---------- 键带标签页标识：两个标签页编辑同一表单各写各的键，不会互相覆盖 ----------
export const draftKey = (formId, tabId) => `${PREFIX}:${formId}:${tabId}`;
export const isDraftKey = (key) => typeof key === 'string' && key.startsWith(`${PREFIX}:`) && key !== INDEX_KEY;
export const parseDraftKey = (key) => {
  const [, formId, tabId] = key.split(':');
  return { formId, tabId };
};

const isQuotaError = (err) => err?.name === 'QuotaExceededError' || err?.code === 22;

// ---------- 内存版适配器：Node 自检用，行为对齐 localStorage（含配额报错） ----------
export class QuotaExceededError extends Error {
  constructor(message = 'QuotaExceededError') {
    super(message);
    this.name = 'QuotaExceededError';
  }
}

export function createMemoryKV({ quotaBytes = Infinity } = {}) {
  const map = new Map();
  // 与真实 localStorage 一致按 UTF-16 码元计费（一个码元 2 字节）
  const sizeOf = (s) => {
    let units = 0;
    for (const ch of s) units += ch.codePointAt(0) > 0xffff ? 2 : 1;
    return units * 2;
  };
  const used = () => [...map.values()].reduce((n, s) => n + sizeOf(s), 0);
  return {
    setItem(key, value) {
      const s = String(value);
      const next = used() - (map.has(key) ? sizeOf(map.get(key)) : 0) + sizeOf(s);
      if (next > quotaBytes) throw new QuotaExceededError();
      map.set(key, s);
    },
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    removeItem: (key) => map.delete(key),
    keys: () => [...map.keys()],
    clear: () => map.clear(),
  };
}

export function createMemoryAttachmentStore() {
  const blobs = new Map();
  return {
    put: async (id, blob) => { blobs.set(id, blob); return id; },
    get: async (id) => (blobs.has(id) ? blobs.get(id) : undefined),
    delete: async (id) => { blobs.delete(id); },
    async deleteMany(ids) { for (const id of ids) blobs.delete(id); },
    keys: async () => [...blobs.keys()],
  };
}

// ---------- 真实浏览器适配器 ----------
export function createLocalStorageKV(storage = globalThis.localStorage) {
  return {
    setItem: (key, value) => storage.setItem(key, value),
    getItem: (key) => storage.getItem(key),
    removeItem: (key) => storage.removeItem(key),
    keys() {
      const out = [];
      for (let i = 0; i < storage.length; i++) out.push(storage.key(i));
      return out;
    },
    clear: () => storage.clear(),
  };
}

// IndexedDB 直接存 Blob/File（结构化克隆），不再 base64，文本层因此保持很小
export function createIDBAttachmentStore(dbName = 'form-drafts', storeName = 'attachments') {
  const open = () => new Promise((resolve, reject) => {
    const req = indexedDB.open(dbName, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(storeName);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const dbp = open();
  const run = (mode, fn) => dbp.then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const req = fn(tx.objectStore(storeName));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    tx.onabort = () => reject(tx.error);
  }));
  return {
    put: (id, blob) => run('readwrite', (store) => store.put(blob, id)).then(() => id),
    get: (id) => run('readonly', (store) => store.get(id)),
    delete: (id) => run('readwrite', (store) => store.delete(id)),
    deleteMany(ids) {
      return ids.reduce((p, id) => p.then(() => run('readwrite', (store) => store.delete(id))), Promise.resolve());
    },
    keys: () => run('readonly', (store) => store.getAllKeys()),
  };
}

// ---------- 草稿管理器 ----------
export function createDraftManager(options = {}) {
  const {
    formId,
    tabId = defaultTabId(),
    kv,
    attachments,
    now = () => Date.now(),
    debounceMs = 400,
    maxDrafts,
    quotaBytes = DEFAULT_QUOTA_BYTES,
    bytesPerDraft = DEFAULT_TEXT_BYTES,
    genId = defaultId,
    attachmentFields,
    onError = null,
  } = options;
  if (!formId) throw new Error('formId 必填');
  if (!kv || !attachments) throw new Error('kv 和 attachments 适配器必填');

  const limit = maxDrafts ?? maxDraftCount({ quotaBytes, bytesPerDraft });
  const key = draftKey(formId, tabId);
  let timer = null;
  let pending = null;       // 等待防抖落盘的文本记录
  let lastSavedAt = 0;
  let lastError = null;
  let uploads = Promise.resolve();

  const report = (err) => { lastError = err; try { onError?.(err); } catch { /* 回调异常不影响主流程 */ } };
  const readIndex = () => {
    try { return JSON.parse(kv.getItem(INDEX_KEY) ?? '[]'); }
    catch { return []; }
  };
  const writeIndex = (rows) => kv.setItem(INDEX_KEY, JSON.stringify(rows));

  // 最近 N 条滚动淘汰：除当前键外按 at 新→旧，只留 limit-1 条，其余连附件一起删
  function commitText(record) {
    const others = readIndex().filter((r) => r.key !== key).sort((a, b) => b.at - a.at);
    const survivors = others.slice(0, limit - 1);
    const dropped = others.slice(limit - 1);
    const droppedIds = dropped.flatMap((r) => r.attachmentIds ?? []);
    for (const r of dropped) kv.removeItem(r.key);
    // 先写数据再写索引：索引写失败只留下孤儿记录，恢复时扫描兜底，绝不丢当前草稿
    kv.setItem(key, JSON.stringify(record));
    writeIndex([{
      key, formId, tabId, at: record.at, bytes: record.bytes, attachmentIds: record.attachmentIds,
    }, ...survivors]);
    if (droppedIds.length) attachments.deleteMany(droppedIds).catch(report);
  }

  // 所有写入失败都收敛到这里，不再让异常冒到全局变成静默丢稿
  function tryCommit(record) {
    try {
      commitText(record);
      return true;
    } catch (err) {
      if (!isQuotaError(err)) { report(err); return false; }
      // 估算和实际占用有偏差时，配额报错就再淘汰最旧一条重试一次
      const victim = readIndex().filter((r) => r.key !== key).sort((a, b) => b.at - a.at).pop();
      if (!victim) { report(err); return false; }
      kv.removeItem(victim.key);
      attachments.deleteMany(victim.attachmentIds ?? []).catch(report);
      try { commitText(record); return true; }
      catch (retryErr) { report(retryErr); return false; }
    }
  }

  function flushText() {
    if (timer) { clearTimeout(timer); timer = null; }
    if (!pending) return false;
    const record = pending;
    pending = null;
    if (tryCommit(record)) { lastSavedAt = record.at; return true; }
    return false;
  }

  const scheduleFlush = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; flushText(); }, debounceMs);
  };

  return {
    // 保存时机：文本输入即防抖增量写（默认 400ms）；附件异步存，不依赖卸载钩子
    save(values) {
      const { text, attachments: atts } = splitDraft(values, attachmentFields, genId);
      const record = {
        formId, tabId, at: now(), text,
        bytes: textBytes(text),
        attachmentIds: atts.map((a) => a.id),
      };
      pending = record;
      scheduleFlush();
      if (atts.length) {
        const p = Promise.all(atts.map((a) => attachments.put(a.id, a.blob))).catch(report);
        uploads = uploads.then(() => p);
      }
      return record;
    },

    // 卸载钩子里调：同步刷文本。IndexedDB 异步不保证被页面销毁前完成，所以不等附件
    flushText,

    // 主动停笔/提交前调：刷文本并等附件写完
    async flush() {
      flushText();
      await uploads;
      return { ok: !lastError, error: lastError };
    },

    // 恢复：同表单取时间戳最新的一条（并列时本标签页优先），附件按 id 对齐
    async restore() {
      let rows = readIndex().filter((r) => r.formId === formId);
      if (!rows.length) {
        // 索引损坏/缺失的兜底：直接扫描 kv
        rows = kv.keys().filter(isDraftKey).map((k) => {
          const meta = parseDraftKey(k);
          if (meta.formId !== formId) return null;
          try { const rec = JSON.parse(kv.getItem(k)); return { key: k, at: rec.at, tabId: rec.tabId, attachmentIds: rec.attachmentIds }; }
          catch { return null; }
        }).filter(Boolean);
      }
      if (!rows.length) return null;
      rows.sort((a, b) => (b.at - a.at) || (a.tabId === tabId ? -1 : 1));
      const row = rows[0];
      let record;
      try { record = JSON.parse(kv.getItem(row.key)); }
      catch (err) { report(err); return null; }
      const ids = record.attachmentIds ?? [];
      const blobs = await Promise.all(ids.map((id) => attachments.get(id)));
      // 文本层存的是 id，附件 id 对应哪个字段由文本层反查，附件库里不再冗余 field
      const fieldOf = (id) => {
        for (const [field, ref] of Object.entries(record.text)) {
          if (ref === id || (Array.isArray(ref) && ref.includes(id))) return field;
        }
        return undefined;
      };
      const found = ids
        .map((id, i) => ({ id, field: fieldOf(id), blob: blobs[i] }))
        .filter((x) => x.blob != null && x.field);
      const missing = ids.filter((id, i) => blobs[i] == null);
      return {
        values: reassembleDraft(record.text, found),
        at: record.at,
        tabId: record.tabId,
        fromOtherTab: record.tabId !== tabId,
        missingAttachments: missing,
      };
    },

    async discard() {
      const row = readIndex().find((r) => r.key === key);
      kv.removeItem(key);
      writeIndex(readIndex().filter((r) => r.key !== key));
      pending = null;
      if (timer) { clearTimeout(timer); timer = null; }
      if (row?.attachmentIds?.length) await attachments.deleteMany(row.attachmentIds).catch(report);
    },

    listDrafts() {
      return readIndex().filter((r) => r.formId === formId)
        .map(({ key: k, tabId: t, at, bytes }) => ({ key: k, tabId: t, at, bytes }));
    },

    // 挂到 pagehide/beforeunload：事件回调里只做同步文本刷盘
    bindUnload(target = globalThis) {
      const handler = () => flushText();
      target.addEventListener('pagehide', handler);
      target.addEventListener('beforeunload', handler);
      return () => {
        target.removeEventListener('pagehide', handler);
        target.removeEventListener('beforeunload', handler);
      };
    },

    // 接 createForm：subscribe 回来的 values 每次变更自动防抖存
    bindAutoSave(form) {
      return form.subscribe(({ values }) => this.save(values));
    },

    get tabId() { return tabId; },
    get key() { return key; },
    get limit() { return limit; },
    get pending() { return pending; },
    get lastSavedAt() { return lastSavedAt; },
    get lastError() { return lastError; },
  };
}
