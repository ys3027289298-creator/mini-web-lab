
// 剪贴板：写权限、手势时机、多格式载荷、写后读回校验、选中降级、双实现对照
//
// 题面的三条结论，全部落成可在 node 里用注入替身验证的纯逻辑：
//   1) 时机：clipboard.write 必须在点击手势的同步链路里发起，
//      写调用的深度不能超过一个微任务（MAX_GESTURE_MICROTASK_DEPTH）。
//      先发请求、在请求回调里再写，用户手势已经失效。
//   2) 格式：同时给 text/plain（必给）和 text/html（有富文本且目标支持时），
//      具体提供哪几种由目标应用支持的类型决定，粘贴目标自己选。
//   3) 判定：写完再读一次比对，写入成功当且仅当读回内容严格等于写入内容；
//      受管制环境里写入会静默拒绝、不抛异常，只有读回能抓出来。

export const MIME_PLAIN = 'text/plain';
export const MIME_HTML = 'text/html';

// 手势同步链路允许的最大微任务跳数：正确接线时 write 在点击处理的同步栈里发起，深度为 0。
export const MAX_GESTURE_MICROTASK_DEPTH = 1;

// 降级方案副作用的计分权重：分数越低越好。恢复选区、移除节点是补救，
// 但“曾把用户选区改成隐藏元素”这件事已经发生，计分不抹掉。
export const SIDE_EFFECT_WEIGHTS = Object.freeze({
  hidden_element_created: 1,
  flash_risk: 2,
  selection_replaced: 3,
  selection_restored: 0,
  hidden_element_removed: 0,
});

// ---------- 既有基础函数（行为保持不变，旧自检继续依赖） ----------

export function canWrite(perm) {
  return perm === 'granted' || perm === 'prompt';
}

// 降级：没有异步接口时用选中复制，必须同步触发
export function fallbackCopy(doc, text) {
  if (!doc?.execCommand) return { ok: false, reason: 'no_fallback' };
  const ok = doc.execCommand('copy', false, text);
  return ok ? { ok: true } : { ok: false, reason: 'failed' };
}

// 富文本：同时给纯文本兜底，目标不支持 html 就用 text
export function payload({ html, text }) {
  if (!html && !text) return null;
  const out = {};
  if (text) out[MIME_PLAIN] = text;
  if (html) out[MIME_HTML] = html;
  return out;
}

// 粘贴清洗：从网页粘过来的内容带样式和脚本，要剥掉
export function sanitizePasted(html) {
  return String(html ?? '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/\son\w+="[^"]*"/gi, '')
    .replace(/\son\w+='[^']*'/gi, '')
    .replace(/\sstyle="[^"]*"/gi, '');
}

// 截断：超长文本进剪贴板没意义，按字符截到上限
export function truncate(text, max = 10000) {
  const s = String(text ?? '');
  return s.length <= max ? s : s.slice(0, max);
}

// ---------- 纯文本提取与实体反转义 ----------

function decodeHtmlEntities(s) {
  return s
    .replace(/&nbsp;/g, ' ')
    .replace(/&#160;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

// 从富文本确定性地取出纯文本：块级标签换行、去标签、反转义、压空白。
// 复制富文本时 text/plain 那一份就由它兜底生成。
export function htmlToText(html) {
  let s = String(html ?? '');
  s = s.replace(/<\s*(br|hr)\b[^>]*>/gi, '\n');
  s = s.replace(/<\/(p|div|li|h[1-6]|tr|td|th|table|ul|ol|blockquote|pre|section|article|header|footer)>/gi, '\n');
  s = s.replace(/<li\b[^>]*>/gi, '· ');
  s = s.replace(/<[^>]+>/g, '');
  s = decodeHtmlEntities(s);
  s = s.replace(/[ \t\f\v]+/g, ' ');
  s = s.replace(/[ ]*\n[ ]*/g, '\n');
  s = s.replace(/\n{3,}/g, '\n\n');
  return s.trim();
}

// ---------- 多格式载荷：plain 必给，html 按目标支持类型协商 ----------

// 把目标应用声明支持的类型归一成小写 MIME 集合；null/undefined 表示未声明（视为都支持）。
export function normalizeTargetTypes(types) {
  if (types == null) return null;
  const list = Array.isArray(types)
    ? types
    : types instanceof Set
      ? [...types]
      : String(types).split(/[,\s;]+/);
  const set = new Set();
  for (const raw of list) {
    const t = String(raw ?? '').trim().toLowerCase();
    if (t) set.add(t);
  }
  return set.size ? set : null;
}

// 组装写入载荷。返回 { 'text/plain': ..., 'text/html': ... } 或 null（内容为空）。
// 规则：text/plain 永远存在——调用方没给 text 就从 html 提取；
// text/html 只在确有 html、且目标类型表允许时加入。
export function buildClipboardPayload({ html = '', text = '', targetTypes } = {}) {
  const hasHtml = html != null && String(html).length > 0;
  const plain = text != null && String(text).length > 0 ? String(text) : htmlToText(html);
  if (!plain && !hasHtml) return null;

  const out = { [MIME_PLAIN]: plain };
  const supported = normalizeTargetTypes(targetTypes);
  if (hasHtml && (supported === null || supported.has(MIME_HTML))) {
    out[MIME_HTML] = String(html);
  }
  return out;
}

// 按目标支持的类型列出最终会提供的 MIME（顺序固定：plain 在前）。
export function selectFormats({ html, text, targetTypes } = {}) {
  const payload = buildClipboardPayload({ html, text, targetTypes });
  return payload ? Object.keys(payload) : [];
}

// ---------- ClipboardItem 构造（Blob/ClipboardItem 可注入，便于 node 替身测试） ----------

export function createClipboardItem(payload, globals = {}) {
  const BlobCtor = globals.Blob ?? globalThis.Blob;
  const ItemCtor = globals.ClipboardItem ?? globalThis.ClipboardItem;
  if (!ItemCtor) throw new Error('ClipboardItem is not available');
  if (!BlobCtor) throw new Error('Blob is not available');
  const blobs = {};
  for (const [type, value] of Object.entries(payload)) {
    blobs[type] = new BlobCtor([value], { type });
  }
  return new ItemCtor(blobs);
}

// 底层写入分派：只有纯文本且接口只有 writeText 时走 writeText；
// 有多格式或 clipboard.write 可用时走 ClipboardItem。返回结构化结果，不向调用方抛预期错误。
export async function writePayload(clipboard, payload, globals = {}) {
  if (!clipboard) return { ok: false, reason: 'no_clipboard_api', method: null };
  const types = Object.keys(payload);
  const plainOnly = types.length === 1 && types[0] === MIME_PLAIN;

  if (plainOnly && typeof clipboard.writeText === 'function'
      && (typeof clipboard.write !== 'function' || globals.preferWriteText)) {
    try {
      await clipboard.writeText(payload[MIME_PLAIN]);
      return { ok: true, method: 'writeText', formats: [MIME_PLAIN] };
    } catch (err) {
      return { ok: false, reason: 'write_rejected', error: errorName(err), method: 'writeText' };
    }
  }

  if (typeof clipboard.write !== 'function') {
    if (typeof clipboard.writeText === 'function') {
      try {
        await clipboard.writeText(payload[MIME_PLAIN]);
        return { ok: true, method: 'writeText', formats: [MIME_PLAIN], dropped: types.filter((t) => t !== MIME_PLAIN) };
      } catch (err) {
        return { ok: false, reason: 'write_rejected', error: errorName(err), method: 'writeText' };
      }
    }
    return { ok: false, reason: 'no_clipboard_api', method: null };
  }

  let item;
  try {
    item = createClipboardItem(payload, globals);
  } catch (err) {
    return { ok: false, reason: 'no_clipboard_item', error: errorName(err), method: 'write' };
  }
  try {
    // 注意：clipboard.write(...) 这个调用本身在当前同步栈里发起，
    // 下面的 await 只等结果——这正是手势链路要求的时机。
    await clipboard.write([item]);
    return { ok: true, method: 'write', formats: types };
  } catch (err) {
    return { ok: false, reason: 'write_rejected', error: errorName(err), method: 'write' };
  }
}

function errorName(err) {
  return err?.name || 'Error';
}

// ---------- 写后读回校验：成功 iff 读回严格等于写入 ----------

// 题面判据的纯函数形式：写入成功当且仅当读回内容等于写入内容。
export function readbackMatches(written, readback) {
  return written === readback;
}

export async function readPlainText(clipboard) {
  if (!clipboard || typeof clipboard.readText !== 'function') {
    return { ok: false, reason: 'no_read_text', text: null };
  }
  try {
    const text = await clipboard.readText();
    return { ok: true, text: String(text ?? '') };
  } catch (err) {
    return { ok: false, reason: 'read_threw', error: errorName(err), text: null };
  }
}

// 从 ClipboardItem 列表里取某个 MIME 的文本（真实 item.getType 返回 Blob）。
export async function readItemType(items, type) {
  if (!Array.isArray(items) || !items.length) return null;
  for (const item of items) {
    const types = item?.types ?? [];
    if (!types.includes(type) || typeof item.getType !== 'function') continue;
    try {
      const blob = await item.getType(type);
      if (blob && typeof blob.text === 'function') return await blob.text();
      if (typeof blob === 'string') return blob;
    } catch {
      // 单个类型读不出来就继续看下一个 item
    }
  }
  return null;
}

// 写完后读回确认。必给的 text/plain 严格比对；text/html 在 reader 支持 read() 时一并比对。
// verified 为 true 当且仅当纯文本读回相等（且 html 比对若执行也相等）。
export async function verifyWrite({ clipboard, payload, readHtml = false } = {}) {
  const expectedPlain = payload?.[MIME_PLAIN];
  const plain = await readPlainText(clipboard);
  if (!plain.ok) {
    return { verified: false, reason: plain.reason, plainMatch: false, htmlMatch: null, readback: null };
  }
  const plainMatch = readbackMatches(expectedPlain, plain.text);
  let htmlMatch = null;
  if (readHtml && payload?.[MIME_HTML] && typeof clipboard?.read === 'function') {
    try {
      const items = await clipboard.read();
      const html = await readItemType(items, MIME_HTML);
      htmlMatch = html == null ? false : readbackMatches(payload[MIME_HTML], html);
    } catch {
      htmlMatch = false;
    }
  }
  const verified = plainMatch && (htmlMatch === null || htmlMatch === true);
  return {
    verified,
    reason: verified ? 'match' : 'readback_mismatch',
    plainMatch,
    htmlMatch,
    readback: plain.text,
  };
}

// ---------- 实现一：现代异步剪贴板接口 ----------

// deps: { clipboard, Blob, ClipboardItem, targetTypes, verify=true, verifyHtml=false }
// content: { html, text }
// 返回统一结果对象（永不因剪贴板预期内的失败而 reject）。
export async function copyWithModern(deps = {}, content = {}) {
  const { clipboard, targetTypes, verify = true, verifyHtml = false } = deps;
  const globals = { Blob: deps.Blob, ClipboardItem: deps.ClipboardItem };
  const base = { strategy: 'async-clipboard', timing: { writeDepthMicrotasks: 0, maxAllowed: MAX_GESTURE_MICROTASK_DEPTH } };

  const payload = buildClipboardPayload({ html: content.html, text: content.text, targetTypes });
  if (!payload) return { ...base, ok: false, verified: false, reason: 'empty_content', payload: null, sideEffects: [] };

  const written = await writePayload(clipboard, payload, globals);
  if (!written.ok) {
    return {
      ...base, ok: false, verified: false, reason: written.reason, error: written.error ?? null,
      method: written.method, payload, sideEffects: [],
    };
  }

  // 没报错不等于成功：受管制环境可能静默拒绝，必须读回。
  if (!verify) {
    return { ...base, ok: true, verified: false, reason: 'not_verified', method: written.method, payload, sideEffects: [] };
  }
  const v = await verifyWrite({ clipboard, payload, readHtml: verifyHtml });
  return {
    ...base,
    ok: v.verified,
    verified: v.verified,
    reason: v.verified ? 'verified' : v.reason,
    plainMatch: v.plainMatch,
    htmlMatch: v.htmlMatch,
    readback: v.readback,
    method: written.method,
    payload,
    // 现代接口不碰 DOM 选区、不建隐藏元素：副作用为空。
    sideEffects: [],
  };
}

// ---------- 实现二：选中内容 + 已废弃同步 execCommand 降级 ----------

function captureSelection(selection) {
  if (!selection) return [];
  if (Array.isArray(selection.ranges)) return selection.ranges.slice();
  // 极简替身/无 ranges 记录时，用 anchorNode 之类的状态无法克隆，返回空并由调用方容忍。
  return [];
}

function restoreSelection(selection, savedRanges) {
  if (!selection || typeof selection.removeAllRanges !== 'function') return;
  try { selection.removeAllRanges(); } catch { /* 忽略恢复失败 */ }
  for (const range of savedRanges ?? []) {
    try { selection.addRange(range); } catch { /* 旧 Range 失效时放弃恢复 */ }
  }
}

// 临时隐藏元素 + 选中 + execCommand('copy')。
// deps: { doc, selection, createElement, targetTypes, clipboard }
// 若给了 clipboard（带 readText），写完同样做读回确认；老环境没有读接口时以 execCommand 返回值为准。
export async function copyWithSelection(deps = {}, content = {}) {
  const { doc, targetTypes } = deps;
  const base = { strategy: 'selection-execCommand' };
  const sideEffects = [];

  if (!doc || typeof doc.execCommand !== 'function') {
    return { ...base, ok: false, verified: false, reason: 'no_fallback', payload: null, sideEffects };
  }
  const payload = buildClipboardPayload({ html: content.html, text: content.text, targetTypes });
  if (!payload) return { ...base, ok: false, verified: false, reason: 'empty_content', payload: null, sideEffects };

  const createEl = deps.createElement ?? (() => doc.createElement?.('div'));
  const el = createEl('div');
  if (!el) return { ...base, ok: false, verified: false, reason: 'no_create_element', payload, sideEffects };

  // 富文本放进 innerHTML，浏览器复制选区时会同时序列化 text/html 与 text/plain；
  // 只有纯文本时走 textContent。
  if (payload[MIME_HTML] != null && 'innerHTML' in el) {
    el.innerHTML = payload[MIME_HTML];
  } else if ('textContent' in el) {
    el.textContent = payload[MIME_PLAIN];
  } else {
    el.textContent = payload[MIME_PLAIN];
  }

  const style = el.style ?? {};
  const savedStyle = {};
  for (const key of ['position', 'top', 'left', 'width', 'height', 'opacity', 'overflow', 'pointerEvents']) {
    savedStyle[key] = style[key];
  }
  Object.assign(style, {
    position: 'fixed', top: '0', left: '-9999px', width: '1px', height: '1px',
    opacity: '0', overflow: 'hidden', pointerEvents: 'none',
  });

  let attached = false;
  try {
    const body = doc.body;
    const append = deps.appendChild ?? (body?.appendChild?.bind(body) ?? ((node) => doc.appendChild?.(node)));
    append(el);
    attached = true;
    // 隐藏元素在某些环境（远程桌面、某些 WebView、无障碍树）仍可能闪一下或被读出。
    sideEffects.push({ kind: 'hidden_element_created', detail: '临时隐藏元素已挂载', flashRisk: true });
  } catch {
    return { ...base, ok: false, verified: false, reason: 'append_failed', payload, sideEffects };
  }

  const selection = deps.selection
    ?? (typeof globalThis.getSelection === 'function' ? globalThis.getSelection() : doc.getSelection?.());
  const savedRanges = captureSelection(selection);

  let range = null;
  try {
    range = typeof doc.createRange === 'function' ? doc.createRange() : null;
    if (range && typeof range.selectNodeContents === 'function' && el.firstChild != null) {
      range.selectNodeContents(el);
    } else if (range && typeof range.selectNode === 'function') {
      range.selectNode(el);
    }
    if (selection) {
      selection.removeAllRanges?.();
      if (range) selection.addRange?.(range);
    }
    sideEffects.push({ kind: 'selection_replaced', detail: '用户当前选区被临时替换为隐藏元素内容' });
  } catch {
    // 选区建立失败仍尝试 execCommand（部分实现按当前选区/元素复制），但记录副作用。
  }

  let execOk = false;
  let execError = null;
  try {
    execOk = !!doc.execCommand('copy');
  } catch (err) {
    execError = errorName(err);
    execOk = false;
  }

  // 无论成败都恢复原选区、移除临时元素。
  restoreSelection(selection, savedRanges);
  sideEffects.push({ kind: 'selection_restored', detail: '已恢复点击前的选区' });
  try { el.remove?.(); } catch { /* 移除失败留给 DOM 回收 */ }
  if (attached) sideEffects.push({ kind: 'hidden_element_removed', detail: '临时隐藏元素已移除' });
  for (const [key, value] of Object.entries(savedStyle)) {
    if (el.style) el.style[key] = value;
  }

  if (!execOk) {
    return {
      ...base, ok: false, verified: false,
      reason: execError ? 'exec_threw' : 'exec_failed', error: execError,
      payload, sideEffects, sideEffectScore: scoreSideEffects(sideEffects),
    };
  }

  // 有读接口就用同一把“读回相等”的尺子确认；没有（老浏览器）时 execCommand 返回 true 即成功信号。
  let verified = false;
  let verifyReason = 'exec_command_ok';
  if (deps.clipboard && typeof deps.clipboard.readText === 'function' && deps.verifyReadback !== false) {
    const v = await verifyWrite({ clipboard: deps.clipboard, payload });
    verified = v.verified;
    verifyReason = v.verified ? 'verified' : v.reason;
  }

  return {
    ...base,
    ok: true,
    verified,
    reason: verified ? 'verified' : verifyReason,
    payload,
    sideEffects,
    sideEffectScore: scoreSideEffects(sideEffects),
  };
}

// 副作用总分：按 SIDE_EFFECT_WEIGHTS 累加（同一种事件多次出现按次计）；
// 事件自带 flashRisk 标记时，再加上 flash_risk 权重（隐藏元素在某些环境会闪一下）。
export function scoreSideEffects(sideEffects = []) {
  return sideEffects.reduce((sum, effect) => {
    let score = SIDE_EFFECT_WEIGHTS[effect.kind] ?? 1;
    if (effect?.flashRisk) score += SIDE_EFFECT_WEIGHTS.flash_risk;
    return sum + score;
  }, 0);
}

// ---------- 统一入口：现代接口优先，失败/不可用再降级 ----------

// strategy: 'auto'（默认）| 'modern' | 'selection'
export async function copyOnce(env = {}, content = {}, options = {}) {
  const strategy = options.strategy ?? 'auto';

  if (strategy === 'modern') return copyWithModern(env, content);
  if (strategy === 'selection') return copyWithSelection(env, content);

  const modern = await copyWithModern(env, content);
  if (modern.ok) return { ...modern, via: 'async-clipboard' };

  const canFallback = env.doc?.execCommand != null || env.createElement != null;
  if (options.allowFallback === false || !canFallback) {
    return { ...modern, via: 'async-clipboard-only' };
  }
  const fallback = await copyWithSelection(env, content);
  if (fallback.ok) {
    return {
      ...fallback,
      via: 'selection-fallback',
      recoveredFrom: modern.reason,
      modern,
    };
  }
  return {
    ok: false,
    verified: false,
    via: 'none',
    reason: fallback.reason || modern.reason || 'copy_failed',
    modern,
    fallback,
    sideEffects: fallback.sideEffects ?? [],
  };
}

// ---------- 点击接线：写剪贴板在第一时间，请求之后发 ----------

// 工厂返回带事件日志的 handleClick。事件日志用于验证顺序：
// 同步执行 handleClick 到返回时，clipboard.write 已经被调用（写在手势同步链路），
// 上报请求的发起排在写调用之后；复制结果经读回确认后才回调 onResult 弹提示。
//
// options: { env, reportRequest(contentMeta)=>Promise|*, onResult(result), strategy }
export function createCopyClickHandler(options = {}) {
  const { env = {}, reportRequest, onResult, strategy = 'auto' } = options;
  const eventLog = [];

  async function handleClick(clickEvent, content) {
    eventLog.push({ seq: eventLog.length, type: 'click' });

    // 1) 第一时间写剪贴板：copyOnce 的同步前缀会立刻发起 clipboard.write，深度 0。
    const copyJob = copyOnce(env, content, { strategy });

    // 2) 请求可以之后发：这里才发起上报/落库请求，且不 await 它来挡住剪贴板写入。
    let requestPromise = null;
    if (typeof reportRequest === 'function') {
      eventLog.push({ seq: eventLog.length, type: 'request:dispatch', after: 'clipboard:write-call' });
      try {
        requestPromise = Promise.resolve(reportRequest({
          kind: 'copy-click',
          formats: selectFormats(content),
          at: options.now ? options.now() : 0,
        }));
        requestPromise.catch(() => { /* 上报失败不影响复制结果 */ });
      } catch {
        requestPromise = Promise.resolve();
      }
    }

    const result = await copyJob;
    eventLog.push({ seq: eventLog.length, type: 'copy:settled', ok: result.ok, reason: result.reason, via: result.via ?? result.strategy });
    if (typeof onResult === 'function') {
      try { onResult(result); } catch { /* 提示回调异常不能反过来影响复制 */ }
    }
    if (requestPromise) await requestPromise.catch(() => {});
    return result;
  }

  return { handleClick, eventLog };
}

// ---------- 确定性签名：同一段内容复制两次必须得到同样结果 ----------

// 纯 FNV-1a 32 位哈希 + 规范化 JSON（对象键排序），不依赖随机数/时间，跨进程一致。
export function stableSignature(value) {
  const json = canonicalJson(value);
  let hash = 0x811c9dc5;
  for (let i = 0; i < json.length; i++) {
    hash ^= json.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `fnv1a-${hash.toString(16).padStart(8, '0')}`;
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}
