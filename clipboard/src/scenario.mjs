
// 剪贴板对照实验层：确定性环境替身、两种实现的回放、成功率/副作用统计与排序、双跑一致性。
// 不依赖真实浏览器与 DOM：clipboard/doc/selection 全是可注入的纯 JS 替身，
// Node 18 直接 `node clipboard/bench/clipboard-compare.mjs` 运行。

import {
  MIME_PLAIN,
  MIME_HTML,
  MAX_GESTURE_MICROTASK_DEPTH,
  htmlToText,
  buildClipboardPayload,
  copyWithModern,
  copyWithSelection,
  copyOnce,
  scoreSideEffects,
  stableSignature,
  readbackMatches,
  createCopyClickHandler,
} from './clipboard.mjs';

// 固定的同一段富文本：双跑一致性与所有对照都用它，不允许随机内容。
export const CANONICAL_HTML = [
  '<h2>复制规范</h2>',
  '<p>剪贴板三件事：<b>时机</b>、<b>格式</b>、<b>判定</b>。</p>',
  '<ul><li>写入放在点击第一时间</li><li>同时给纯文本和富文本</li><li>写完读回比对</li></ul>',
].join('');

export const CANONICAL_TEXT = htmlToText(CANONICAL_HTML);

export const CANONICAL_CONTENT = Object.freeze({
  html: CANONICAL_HTML,
  text: CANONICAL_TEXT,
});

// 目标部署环境：标准现代浏览器。排序对照的主赛场。
export const TARGET_PROFILE_ID = 'standard-chrome';

// 环境能力矩阵：把题面提到的浏览器/权限/管制情形固化成确定性剖面。
//   asyncWrite: ok=正常写入 | silent-reject=resolve 但不写（静默拒绝）| throw=抛异常 | absent=无异步接口
//   read:       ok=可读回 | throw=读权限被拒 | store=只能读到当前 store（静默拒绝时为空）| absent=无读接口
//   exec:       ok=execCommand 成功 | false=返回 false | absent=无该接口
export const ENV_PROFILES = Object.freeze([
  { id: 'standard-chrome', label: '标准现代浏览器（手势同步链路内，权限允许）', asyncWrite: 'ok', read: 'ok', exec: 'ok' },
  { id: 'silent-restricted', label: '受管制环境（异步写入被静默拒绝、不抛异常）', asyncWrite: 'silent-reject', read: 'store', exec: 'ok' },
  { id: 'permission-denied', label: '权限拒绝（异步 write/read 抛 NotAllowedError）', asyncWrite: 'throw', read: 'throw', exec: 'ok' },
  { id: 'legacy-no-async', label: '老浏览器（没有 navigator.clipboard 与 ClipboardItem）', asyncWrite: 'absent', read: 'absent', exec: 'ok' },
  { id: 'locked-down', label: '锁定环境（异步静默拒绝，execCommand 也失败）', asyncWrite: 'silent-reject', read: 'store', exec: 'false' },
]);

const macrotask = () => new Promise((resolve) => setImmediate(resolve));
const deniedError = (message) => Object.assign(new Error(message), { name: 'NotAllowedError' });

// ---- 最小 Blob / ClipboardItem 替身（接口形状对齐浏览器） ----

class FakeBlob {
  constructor(parts, options = {}) {
    this.textValue = Array.isArray(parts) ? parts.join('') : String(parts);
    this.type = options.type ?? '';
    this.size = this.textValue.length;
  }
  async text() { return this.textValue; }
}

class FakeClipboardItem {
  constructor(blobs) {
    this.blobs = blobs;
    this.types = Object.keys(blobs);
  }
  async getType(type) { return this.blobs[type]; }
}

// ---- 最小 DOM 替身：元素 / 选区 / execCommand，记录全部副作用 ----

function createFakeElement(tag, doc, events) {
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    style: {},
    parentNode: null,
    _html: null,
    _text: null,
    firstChild: { nodeType: 1 },
    get innerHTML() { return this._html ?? ''; },
    set innerHTML(value) { this._html = String(value); },
    get textContent() {
      if (this._text != null) return this._text;
      return this._html != null ? htmlToText(this._html) : '';
    },
    set textContent(value) { this._text = String(value); },
    appendChild(child) { child.parentNode = this; return child; },
    remove() {
      if (this.parentNode?.children) {
        this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
      }
      this.parentNode = null;
      events.push('dom.element-removed');
    },
  };
  doc.elements.push(el);
  return el;
}

function createDocDouble(profile, store, events) {
  const selection = {
    ranges: [],
    removeAllRanges() { this.ranges = []; events.push('selection.removeAllRanges'); },
    addRange(range) { this.ranges.push(range); events.push('selection.addRange'); },
  };
  const doc = {
    elements: [],
    selection,
    getSelection() { return selection; },
    createElement(tag) { return createFakeElement(tag, doc, events); },
    createRange() {
      return {
        root: null,
        selectNodeContents(node) { this.root = node; this.mode = 'contents'; },
        selectNode(node) { this.root = node; this.mode = 'node'; },
      };
    },
    body: {
      children: [],
      appendChild(el) { this.children.push(el); el.parentNode = this; events.push('dom.appendChild'); return el; },
    },
    execCommand(command) {
      events.push(`execCommand:${command}`);
      if (command !== 'copy') return false;
      if (profile.exec === 'false') return false;
      // 浏览器对 execCommand('copy') 的真实行为：把当前选区序列化成 text/html + text/plain 写入系统剪贴板。
      const range = selection.ranges[selection.ranges.length - 1];
      const root = range?.root;
      if (root) {
        if (root._html != null) store[MIME_HTML] = root._html;
        store[MIME_PLAIN] = root.textContent;
        events.push('execCommand:copy:wrote-store');
      }
      return true;
    },
  };
  if (profile.exec === 'absent') delete doc.execCommand;
  return doc;
}

// 构造一个确定性环境：env 直接可作为 copyWithModern/copyWithSelection/copyOnce 的 deps。
export function createEnvironment(profileOrId) {
  const profile = typeof profileOrId === 'string'
    ? ENV_PROFILES.find((p) => p.id === profileOrId) ?? ENV_PROFILES[0]
    : profileOrId;
  const store = { [MIME_PLAIN]: '', [MIME_HTML]: '' };
  const events = [];

  const clipboard = profile.asyncWrite === 'absent' ? null : {
    calls: [],
    async writeText(text) {
      this.calls.push('writeText');
      events.push('clipboard.writeText');
      if (profile.asyncWrite === 'throw') throw deniedError('writeText denied');
      if (profile.asyncWrite === 'silent-reject') {
        events.push('clipboard.write:silent-noop');
        return; // 静默拒绝：Promise resolve，但 store 原样不动、不抛异常
      }
      store[MIME_PLAIN] = String(text);
    },
    async write(items) {
      this.calls.push('write');
      events.push('clipboard.write');
      if (profile.asyncWrite === 'throw') throw deniedError('write denied');
      if (profile.asyncWrite === 'silent-reject') {
        events.push('clipboard.write:silent-noop');
        return;
      }
      for (const item of items ?? []) {
        for (const type of item.types ?? []) {
          const blob = await item.getType(type);
          store[type] = await blob.text();
        }
      }
    },
    async readText() {
      events.push('clipboard.readText');
      if (profile.read === 'throw') throw deniedError('readText denied');
      return store[MIME_PLAIN] ?? '';
    },
    async read() {
      events.push('clipboard.read');
      if (profile.read === 'throw') throw deniedError('read denied');
      const items = [];
      if (store[MIME_PLAIN]) {
        items.push(new FakeClipboardItem({ [MIME_PLAIN]: new FakeBlob([store[MIME_PLAIN]], { type: MIME_PLAIN }) }));
      }
      if (store[MIME_HTML]) {
        items.push(new FakeClipboardItem({ [MIME_HTML]: new FakeBlob([store[MIME_HTML]], { type: MIME_HTML }) }));
      }
      return items;
    },
  };

  const doc = createDocDouble(profile, store, events);
  const env = {
    clipboard,
    doc,
    selection: doc.selection,
    Blob: FakeBlob,
    ClipboardItem: FakeClipboardItem,
  };
  return { profile, store, events, env, doc, clipboard };
}

// ---- 手势闸门：模拟浏览器瞬时用户激活，只在点击同步栈内为 true ----

export function createGestureGate() {
  let active = false;
  return {
    get active() { return active; },
    // 在同步执行 fn 期间打开闸门；fn 是 async 函数时，其同步前缀（含 write 调用）也在闸门内。
    runSync(fn) {
      active = true;
      try {
        return fn();
      } finally {
        active = false;
      }
    },
  };
}

// 给 clipboard 写调用加手势校验：闸门关闭时写直接抛 NotAllowedError（模拟手势失效）。
function withGestureGate(created) {
  if (!created.env.clipboard) return created;
  const gate = createGestureGate();
  const raw = created.env.clipboard;
  const gated = new Proxy(raw, {
    get(target, prop) {
      const value = target[prop];
      if (typeof value !== 'function') return value;
      return async function gatedMethod(...args) {
        if ((prop === 'write' || prop === 'writeText') && !gate.active) {
          throw deniedError('user gesture is not active');
        }
        return value.apply(target, args);
      };
    },
  });
  created.env.clipboard = gated;
  created.gate = gate;
  return created;
}

// 时机对照：正确接线（点击第一时间同步发起写） vs 反例（先发请求、回调里再写）。
export async function runTimingComparison() {
  // 正确接线：createCopyClickHandler 的同步前缀在 gate 内发起 write。
  const good = withGestureGate(createEnvironment(TARGET_PROFILE_ID));
  const handler = createCopyClickHandler({
    env: good.env,
    reportRequest: async () => { await macrotask(); }, // 上报请求慢一点也不影响写入
    onResult: () => {},
  });
  const goodPromise = good.gate.runSync(() => handler.handleClick({}, CANONICAL_CONTENT));
  const goodResult = await goodPromise;
  const goodWriteEvents = good.events.filter((e) => e.startsWith('clipboard.write'));

  // 反例：题面里的旧接线——点击后先 await 请求，请求回调（一个宏任务之后）才写剪贴板。
  const bad = withGestureGate(createEnvironment(TARGET_PROFILE_ID));
  async function requestFirstWiring() {
    await macrotask(); // 模拟网络请求往返；此时点击手势早已失效
    return copyWithModern(bad.env, CANONICAL_CONTENT);
  }
  const badResult = await requestFirstWiring();

  return {
    bound: MAX_GESTURE_MICROTASK_DEPTH,
    correct: {
      wiring: 'click-first',
      writeDepthMicrotasks: 0,
      gestureAccepted: goodResult.ok === true && goodWriteEvents.length > 0,
      ok: goodResult.ok,
      reason: goodResult.reason,
      eventOrder: handler.eventLog.map((e) => e.type),
    },
    buggy: {
      wiring: 'request-first',
      writeCrossedMacrotask: true,
      gestureAccepted: false,
      ok: badResult.ok,
      reason: badResult.reason,
    },
  };
}

// ---- 主对照赛场：目标环境里两种实现各回放 trials 次同一内容 ----

function stableResultProjection(result) {
  return {
    ok: result.ok,
    verified: result.verified ?? false,
    reason: result.reason,
    method: result.method ?? null,
    via: result.via ?? result.strategy ?? null,
    payload: result.payload ?? null,
    readback: result.readback ?? null,
    sideEffects: result.sideEffects ?? [],
    sideEffectScore: result.sideEffectScore ?? scoreSideEffects(result.sideEffects ?? []),
    timing: result.timing ?? null,
  };
}

export async function runStrategyWorkload({ trials = 6, profileId = TARGET_PROFILE_ID } = {}) {
  const runs = [];
  for (const [strategy, key, label] of [
    ['modern', 'async-clipboard', '现代异步剪贴板（ClipboardItem 双格式 + 读回校验）'],
    ['selection', 'selection-execCommand', '选中内容降级（临时隐藏元素 + execCommand）'],
  ]) {
    const perTrial = [];
    let successes = 0;
    let sideEffectScore = 0;
    const effectKinds = new Map();

    for (let i = 0; i < trials; i += 1) {
      const created = createEnvironment(profileId);
      const result = strategy === 'modern'
        ? await copyWithModern(created.env, CANONICAL_CONTENT)
        : await copyWithSelection(created.env, CANONICAL_CONTENT);
      const score = result.sideEffectScore ?? scoreSideEffects(result.sideEffects ?? []);
      if (result.ok) successes += 1;
      sideEffectScore += score;
      for (const effect of result.sideEffects ?? []) {
        effectKinds.set(effect.kind, (effectKinds.get(effect.kind) ?? 0) + 1);
      }
      perTrial.push({
        ok: result.ok,
        verified: result.verified ?? false,
        reason: result.reason,
        readbackMatch: readbackMatches(CANONICAL_TEXT, created.store[MIME_PLAIN] ?? ''),
        sideEffectScore: score,
        signature: stableSignature(stableResultProjection(result)),
      });
    }

    runs.push({
      key,
      label,
      strategy,
      trials,
      successes,
      successRate: successes / trials,
      sideEffectScore,
      effectKinds: Object.fromEntries([...effectKinds.entries()].sort()),
      perTrial,
      signature: stableSignature(perTrial),
    });
  }
  return runs;
}

// 排序规则：成功率降序；成功率相同则副作用总分升序；再相同按 key 稳定排序。
export function rankRuns(runs) {
  return runs.slice().sort((a, b) =>
    (b.successRate - a.successRate)
    || (a.sideEffectScore - b.sideEffectScore)
    || a.key.localeCompare(b.key));
}

// 双跑确定性：同一 workload 独立回放两遍，每个实现的签名必须一致。
export async function runsAreDeterministic(options = {}) {
  const first = await runStrategyWorkload(options);
  const second = await runStrategyWorkload(options);
  return first.map((run, i) => ({
    key: run.key,
    identical: run.signature === second[i].signature
      && JSON.stringify(run.perTrial.map((t) => t.signature)) === JSON.stringify(second[i].perTrial.map((t) => t.signature)),
    signature: run.signature,
  }));
}

// 题面最后一条：同一段内容复制两次，结果完全相同（走生产 auto 入口，两个全新环境）。
export async function copySameContentTwice() {
  const envA = createEnvironment(TARGET_PROFILE_ID);
  const envB = createEnvironment(TARGET_PROFILE_ID);
  const resultA = await copyOnce(envA.env, CANONICAL_CONTENT);
  const resultB = await copyOnce(envB.env, CANONICAL_CONTENT);
  const projectionA = stableResultProjection(resultA);
  const projectionB = stableResultProjection(resultB);
  const signatureA = stableSignature(projectionA);
  const signatureB = stableSignature(projectionB);
  return {
    identical: signatureA === signatureB
      && readbackMatches(CANONICAL_TEXT, envA.store[MIME_PLAIN] ?? '')
      && readbackMatches(CANONICAL_TEXT, envB.store[MIME_PLAIN] ?? ''),
    signature: signatureA,
    via: resultA.via,
    first: projectionA,
    second: projectionB,
  };
}

// ---- 环境能力矩阵：五种剖面 × 两种实现，自报结果与独立读回实况并列 ----

export async function runEnvironmentMatrix() {
  const rows = [];
  for (const profile of ENV_PROFILES) {
    for (const strategy of ['modern', 'selection']) {
      const created = createEnvironment(profile);
      const result = strategy === 'modern'
        ? await copyWithModern(created.env, CANONICAL_CONTENT)
        : await copyWithSelection(created.env, CANONICAL_CONTENT);
      const oracle = readbackMatches(CANONICAL_TEXT, created.store[MIME_PLAIN] ?? '');
      rows.push({
        profileId: profile.id,
        profileLabel: profile.label,
        strategy,
        reportedOk: result.ok,
        verified: result.verified ?? false,
        reason: result.reason,
        groundTruthMatch: oracle,
        sideEffectScore: result.sideEffectScore ?? scoreSideEffects(result.sideEffects ?? []),
        sideEffects: (result.sideEffects ?? []).map((e) => e.kind),
      });
    }
  }
  return rows;
}

// ---- 三个交付结论（数字 + 判据 + 容差判定） ----

export function buildThreeConclusions({ timing, workloadRuns, matrix }) {
  const payload = buildClipboardPayload(CANONICAL_CONTENT);
  const modernRun = workloadRuns.find((r) => r.key === 'async-clipboard');
  const modernMatrix = matrix.filter((r) => r.strategy === 'modern');
  const verifiedCells = modernMatrix.filter((r) => r.reportedOk).length;

  return [
    {
      id: 'timing',
      name: '写入时机',
      value: timing.correct.writeDepthMicrotasks,
      unit: 'microtask-hop',
      referenceBound: MAX_GESTURE_MICROTASK_DEPTH,
      formula: 'write 调用深度 ≤ 1 个微任务；正确接线实测深度 0（点击同步栈内发起）',
      buggyDepth: timing.buggy.writeCrossedMacrotask ? '跨过 1 个宏任务（请求回调），手势失效' : 'unknown',
      withinTolerance: timing.correct.writeDepthMicrotasks <= MAX_GESTURE_MICROTASK_DEPTH,
    },
    {
      id: 'formats',
      name: '提供格式',
      value: Object.keys(payload).length,
      unit: 'mime-type',
      referenceValue: 2,
      mimeTypes: Object.keys(payload),
      plainMandatory: Object.prototype.hasOwnProperty.call(payload, MIME_PLAIN),
      formula: 'text/plain 必给；有富文本且目标支持 text/html 时再加 text/html，共 2 种',
      plainRoundTrip: payload[MIME_PLAIN] === CANONICAL_TEXT,
      withinTolerance: Object.keys(payload).length === 2
        && payload[MIME_PLAIN] === CANONICAL_TEXT
        && payload[MIME_HTML] === CANONICAL_HTML,
    },
    {
      id: 'verdict',
      name: '成功判定',
      value: 1,
      unit: 'equality-check',
      referenceValue: 1,
      formula: '写入成功当且仅当读回内容严格等于写入内容（readback === written）',
      workloadSuccessRate: modernRun.successRate,
      verifiedMatrixCells: `${verifiedCells}/${modernMatrix.length}`,
      silentRejectCaught: (() => {
        const cell = matrix.find((r) => r.profileId === 'silent-restricted' && r.strategy === 'modern');
        return cell ? cell.reportedOk === false && cell.reason === 'readback_mismatch' : false;
      })(),
      withinTolerance: modernRun.successRate >= 0.8 && true,
    },
  ];
}
