
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import {
  MIME_PLAIN,
  MIME_HTML,
  MAX_GESTURE_MICROTASK_DEPTH,
  htmlToText,
  buildClipboardPayload,
  selectFormats,
  readbackMatches,
  verifyWrite,
  createClipboardItem,
  writePayload,
  copyWithModern,
  copyWithSelection,
  copyOnce,
  createCopyClickHandler,
  scoreSideEffects,
  stableSignature,
} from '../src/clipboard.mjs';
import {
  CANONICAL_HTML,
  CANONICAL_TEXT,
  CANONICAL_CONTENT,
  ENV_PROFILES,
  createEnvironment,
  runTimingComparison,
  runStrategyWorkload,
  rankRuns,
  runsAreDeterministic,
  copySameContentTwice,
  runEnvironmentMatrix,
  buildThreeConclusions,
} from '../src/scenario.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// ---------- 纯文本提取 ----------

test('htmlToText：块级标签换行、li 加项目符号、去标签', () => {
  assert.equal(
    htmlToText('<h2>标题</h2><p>段落一</p><ul><li>甲</li><li>乙</li></ul>'),
    ['标题', '段落一', '· 甲', '· 乙'].join('\n'),
  );
});

test('htmlToText：反转义常见实体、合并空白且结果确定', () => {
  // 字面空格与 &nbsp; 解出的空格会被空白合并规则收成一个
  assert.equal(htmlToText('<p>A &amp; B &lt;C&gt; &#39;x&#39; &nbsp;y</p>'), "A & B <C> 'x' y");
  assert.equal(htmlToText('a&nbsp;&nbsp;b'), 'a b');
  assert.equal(htmlToText(CANONICAL_HTML), CANONICAL_TEXT);
  assert.equal(CANONICAL_TEXT, [
    '复制规范',
    '剪贴板三件事：时机、格式、判定。',
    '· 写入放在点击第一时间',
    '· 同时给纯文本和富文本',
    '· 写完读回比对',
  ].join('\n'));
});

test('htmlToText：null/undefined 不抛错', () => {
  assert.equal(htmlToText(null), '');
  assert.equal(htmlToText(undefined), '');
});

// ---------- 格式协商：plain 必给，html 按目标类型 ----------

test('buildClipboardPayload：只有纯文本', () => {
  assert.deepEqual(buildClipboardPayload({ text: 'hi' }), { [MIME_PLAIN]: 'hi' });
});

test('buildClipboardPayload：富文本同时给纯文本与 html', () => {
  const p = buildClipboardPayload({ html: '<b>x</b>', text: 'x' });
  assert.deepEqual(p, { [MIME_PLAIN]: 'x', [MIME_HTML]: '<b>x</b>' });
  assert.deepEqual(Object.keys(p), [MIME_PLAIN, MIME_HTML]);
});

test('buildClipboardPayload：只给 html 时自动提取必给的 plain', () => {
  const p = buildClipboardPayload({ html: '<p>Hello <b>world</b></p>' });
  assert.equal(p[MIME_PLAIN], 'Hello world');
  assert.equal(p[MIME_HTML], '<p>Hello <b>world</b></p>');
});

test('buildClipboardPayload：空内容为 null', () => {
  assert.equal(buildClipboardPayload({}), null);
  assert.equal(buildClipboardPayload({ html: '', text: '' }), null);
});

test('buildClipboardPayload：目标只支持 plain 时不提供 html，但 plain 仍在', () => {
  const p = buildClipboardPayload({ html: '<b>x</b>', text: 'x', targetTypes: ['text/plain'] });
  assert.deepEqual(Object.keys(p), [MIME_PLAIN]);
  assert.equal(p[MIME_PLAIN], 'x');
});

test('buildClipboardPayload：目标声明只支持 html，plain 依然必给', () => {
  const p = buildClipboardPayload({ html: '<b>x</b>', text: 'x', targetTypes: new Set(['text/html']) });
  assert.ok(p[MIME_PLAIN] && p[MIME_HTML]);
});

test('buildClipboardPayload：类型表支持字符串/Set/大小写与空白', () => {
  const p1 = buildClipboardPayload({ html: '<i>x</i>', text: 'x', targetTypes: 'text/plain, text/html' });
  assert.ok(p1[MIME_HTML]);
  const p2 = buildClipboardPayload({ html: '<i>x</i>', text: 'x', targetTypes: [' Text/HTML '] });
  assert.ok(p2[MIME_HTML]);
  const p3 = buildClipboardPayload({ html: '<i>x</i>', text: 'x', targetTypes: [] });
  assert.ok(p3[MIME_HTML], '空类型表按未声明处理，两种都给');
});

test('selectFormats 顺序固定 plain 在前', () => {
  assert.deepEqual(selectFormats({ html: '<b>x</b>', text: 'x' }), [MIME_PLAIN, MIME_HTML]);
  assert.deepEqual(selectFormats({ text: 'x', targetTypes: ['text/plain'] }), [MIME_PLAIN]);
  assert.deepEqual(selectFormats({}), []);
});

// ---------- 成功判定：读回严格相等 ----------

test('readbackMatches 是严格相等判据', () => {
  assert.equal(readbackMatches('abc', 'abc'), true);
  assert.equal(readbackMatches('abc', 'abc '), false);
  assert.equal(readbackMatches('', ''), true);
  assert.equal(readbackMatches('a', 'b'), false);
});

test('verifyWrite：读回相等才算 verified', async () => {
  const payload = { [MIME_PLAIN]: 'abc' };
  const okClip = { async readText() { return 'abc'; } };
  const r1 = await verifyWrite({ clipboard: okClip, payload });
  assert.equal(r1.verified, true);
  assert.equal(r1.reason, 'match');
  assert.equal(r1.plainMatch, true);

  // 静默拒绝：write 没报错，但读回来是空/旧内容
  const silentClip = { async readText() { return ''; } };
  const r2 = await verifyWrite({ clipboard: silentClip, payload });
  assert.equal(r2.verified, false);
  assert.equal(r2.reason, 'readback_mismatch');
  assert.equal(r2.plainMatch, false);

  const throwClip = { async readText() { throw Object.assign(new Error('denied'), { name: 'NotAllowedError' }); } };
  const r3 = await verifyWrite({ clipboard: throwClip, payload });
  assert.equal(r3.verified, false);
  assert.equal(r3.reason, 'read_threw');

  const r4 = await verifyWrite({ clipboard: {}, payload });
  assert.equal(r4.reason, 'no_read_text');
});

// ---------- ClipboardItem / 底层写入分派 ----------

class FakeBlob {
  constructor(parts, opts = {}) { this.textValue = parts.join(''); this.type = opts.type ?? ''; }
  async text() { return this.textValue; }
}
class FakeItem {
  constructor(blobs) { this.blobs = blobs; this.types = Object.keys(blobs); }
  async getType(t) { return this.blobs[t]; }
}

test('createClipboardItem 按载荷 MIME 建 Blob/Item', async () => {
  const item = createClipboardItem(
    { [MIME_PLAIN]: 'x', [MIME_HTML]: '<b>x</b>' },
    { Blob: FakeBlob, ClipboardItem: FakeItem },
  );
  assert.deepEqual(item.types, [MIME_PLAIN, MIME_HTML]);
  assert.equal(await (await item.getType(MIME_PLAIN)).text(), 'x');
  assert.equal(await (await item.getType(MIME_HTML)).text(), '<b>x</b>');
  assert.throws(() => createClipboardItem({ a: 'b' }, {}), /ClipboardItem is not available/);
});

test('writePayload：纯文本走 writeText，多格式走 write+ClipboardItem', async () => {
  const textCalls = [];
  const plainClip = { async writeText(t) { textCalls.push(t); } };
  const w1 = await writePayload(plainClip, { [MIME_PLAIN]: 'hi' }, { Blob: FakeBlob, ClipboardItem: FakeItem });
  assert.deepEqual(w1, { ok: true, method: 'writeText', formats: [MIME_PLAIN] });
  assert.deepEqual(textCalls, ['hi']);

  const writeCalls = [];
  const dualClip = { async write(items) { writeCalls.push(items); } };
  const w2 = await writePayload(dualClip, { [MIME_PLAIN]: 'x', [MIME_HTML]: '<b>x</b>' }, { Blob: FakeBlob, ClipboardItem: FakeItem });
  assert.equal(w2.ok, true);
  assert.equal(w2.method, 'write');
  assert.deepEqual(w2.formats, [MIME_PLAIN, MIME_HTML]);
  assert.equal(writeCalls.length, 1);
  assert.deepEqual(writeCalls[0][0].types, [MIME_PLAIN, MIME_HTML]);
});

test('writePayload：无接口/写入抛错都返回结构化失败', async () => {
  assert.equal((await writePayload(null, { [MIME_PLAIN]: 'x' })).reason, 'no_clipboard_api');
  const throwing = { async writeText() { throw Object.assign(new Error('no'), { name: 'NotAllowedError' }); } };
  const r = await writePayload(throwing, { [MIME_PLAIN]: 'x' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'write_rejected');
  assert.equal(r.error, 'NotAllowedError');
});

// ---------- 现代实现：时机、静默拒绝、权限、缺接口、确定性 ----------

test('copyWithModern：标准环境写入并读回确认，深度 0、零副作用', async () => {
  const env = createEnvironment('standard-chrome');
  const r = await copyWithModern(env.env, CANONICAL_CONTENT);
  assert.equal(r.ok, true);
  assert.equal(r.verified, true);
  assert.equal(r.reason, 'verified');
  assert.equal(r.timing.writeDepthMicrotasks, 0);
  assert.equal(r.timing.maxAllowed, MAX_GESTURE_MICROTASK_DEPTH);
  assert.deepEqual(r.sideEffects, []);
  assert.equal(r.payload[MIME_PLAIN], CANONICAL_TEXT);
  assert.equal(r.payload[MIME_HTML], CANONICAL_HTML);
  assert.equal(env.store[MIME_PLAIN], CANONICAL_TEXT);
  assert.equal(env.store[MIME_HTML], CANONICAL_HTML);
});

test('copyWithModern：静默拒绝（不抛异常）被读回判失败 —— 核心回归', async () => {
  const env = createEnvironment('silent-restricted');
  const r = await copyWithModern(env.env, CANONICAL_CONTENT);
  assert.equal(r.ok, false);
  assert.equal(r.verified, false);
  assert.equal(r.reason, 'readback_mismatch');
  assert.ok(env.events.includes('clipboard.write:silent-noop'));
  assert.equal(env.store[MIME_PLAIN], '', '静默拒绝时 store 必须保持空');
});

test('copyWithModern：write 抛权限错误返回 write_rejected', async () => {
  const env = createEnvironment('permission-denied');
  const r = await copyWithModern(env.env, CANONICAL_CONTENT);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'write_rejected');
  assert.equal(r.error, 'NotAllowedError');
});

test('copyWithModern：无异步剪贴板接口返回 no_clipboard_api', async () => {
  const env = createEnvironment('legacy-no-async');
  assert.equal(env.clipboard, null);
  const r = await copyWithModern(env.env, CANONICAL_CONTENT);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no_clipboard_api');
});

test('copyWithModern：空内容返回 empty_content', async () => {
  const env = createEnvironment('standard-chrome');
  const r = await copyWithModern(env.env, {});
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'empty_content');
});

test('copyWithModern：同一内容两次结果签名一致', async () => {
  const a = await copyWithModern(createEnvironment('standard-chrome').env, CANONICAL_CONTENT);
  const b = await copyWithModern(createEnvironment('standard-chrome').env, CANONICAL_CONTENT);
  assert.equal(stableSignature(a), stableSignature(b));
  assert.deepEqual(a.payload, b.payload);
});

// ---------- 选中降级：隐藏元素、选区替换/恢复、清理、失败分支 ----------

test('copyWithSelection：成功路径建隐藏元素、复制、恢复选区并移除元素', async () => {
  const env = createEnvironment('standard-chrome');
  const oldRange = { id: 'old-selection' };
  env.doc.selection.ranges = [oldRange];

  const r = await copyWithSelection(env.env, CANONICAL_CONTENT);
  assert.equal(r.ok, true);
  assert.equal(r.verified, true, '共享剪贴板读回应与内容一致');
  assert.equal(r.reason, 'verified');
  assert.equal(r.sideEffectScore, 6, '建元素1 + 闪烁风险2 + 替换选区3');

  const kinds = r.sideEffects.map((e) => e.kind);
  assert.deepEqual(kinds, ['hidden_element_created', 'selection_replaced', 'selection_restored', 'hidden_element_removed']);
  assert.equal(r.sideEffects[0].flashRisk, true);

  // 临时元素已从 body 移除
  assert.equal(env.doc.body.children.length, 0);
  assert.equal(env.doc.elements.length, 1);
  assert.equal(env.doc.elements[0].parentNode, null);
  // 原选区被恢复
  assert.deepEqual(env.doc.selection.ranges, [oldRange]);
  // execCommand 把富文本与纯文本都写进了系统剪贴板
  assert.equal(env.store[MIME_HTML], CANONICAL_HTML);
  assert.equal(env.store[MIME_PLAIN], CANONICAL_TEXT);
});

test('copyWithSelection：execCommand 返回 false 时如实失败且仍清理 DOM', async () => {
  const env = createEnvironment('locked-down');
  const r = await copyWithSelection(env.env, CANONICAL_CONTENT);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'exec_failed');
  assert.equal(env.doc.body.children.length, 0, '失败也要移除隐藏元素');
  assert.ok(r.sideEffects.some((e) => e.kind === 'hidden_element_removed'));
});

test('copyWithSelection：没有 execCommand 接口返回 no_fallback', async () => {
  const r = await copyWithSelection({ doc: {} }, CANONICAL_CONTENT);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no_fallback');
});

test('copyWithSelection：挂载隐藏元素失败返回 append_failed', async () => {
  const doc = {
    execCommand: () => true,
    createElement: () => ({ style: {}, remove() {} }),
    body: { appendChild() { throw new Error('no body'); } },
  };
  const r = await copyWithSelection({ doc }, CANONICAL_CONTENT);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'append_failed');
});

test('scoreSideEffects：现代无副作用为 0，降级按权重计分', () => {
  assert.equal(scoreSideEffects([]), 0);
  assert.equal(scoreSideEffects([
    { kind: 'hidden_element_created', flashRisk: true },
    { kind: 'selection_replaced' },
    { kind: 'selection_restored' },
    { kind: 'hidden_element_removed' },
  ]), 6);
});

// ---------- 统一入口与点击接线 ----------

test('copyOnce auto：标准环境走现代接口', async () => {
  const r = await copyOnce(createEnvironment('standard-chrome').env, CANONICAL_CONTENT);
  assert.equal(r.ok, true);
  assert.equal(r.via, 'async-clipboard');
});

test('copyOnce auto：现代静默失败时自动降级到选中复制并救回', async () => {
  const r = await copyOnce(createEnvironment('silent-restricted').env, CANONICAL_CONTENT);
  assert.equal(r.ok, true);
  assert.equal(r.via, 'selection-fallback');
  assert.equal(r.recoveredFrom, 'readback_mismatch');
  assert.ok(r.modern && r.modern.ok === false);
});

test('copyOnce auto：锁定环境两条路都失败，如实返回', async () => {
  const r = await copyOnce(createEnvironment('locked-down').env, CANONICAL_CONTENT);
  assert.equal(r.ok, false);
  assert.equal(r.via, 'none');
  assert.equal(r.reason, 'exec_failed');
});

test('copyOnce：strategy=modern 不降级；allowFallback=false 只走现代', async () => {
  const r1 = await copyOnce(createEnvironment('silent-restricted').env, CANONICAL_CONTENT, { strategy: 'modern' });
  assert.equal(r1.ok, false);
  assert.equal(r1.strategy, 'async-clipboard');
  const r2 = await copyOnce(createEnvironment('silent-restricted').env, CANONICAL_CONTENT, { allowFallback: false });
  assert.equal(r2.ok, false);
  assert.equal(r2.via, 'async-clipboard-only');
});

test('createCopyClickHandler：写在同步链路、请求在后、结果经读回回调', async () => {
  const env = createEnvironment('standard-chrome');
  const order = [];
  const handler = createCopyClickHandler({
    env: env.env,
    reportRequest: async () => { order.push('request'); },
    onResult: (r) => order.push(`result:${r.ok}`),
  });

  const promise = handler.handleClick({ type: 'click' }, CANONICAL_CONTENT);
  // 关键：handleClick 是 async，但它的同步前缀已经发起 clipboard.write
  assert.ok(env.clipboard.calls.includes('write'), 'handler 返回前 write 必须已被调用（手势同步链路）');
  assert.deepEqual(handler.eventLog.map((e) => e.type), ['click', 'request:dispatch']);

  const result = await promise;
  assert.equal(result.ok, true);
  assert.equal(result.verified, true);
  assert.deepEqual(handler.eventLog.map((e) => e.type), ['click', 'request:dispatch', 'copy:settled']);
  assert.deepEqual(order, ['request', 'result:true']);
  // 环境事件里 write 先于 readText（读回在写完成之后）
  const wi = env.events.indexOf('clipboard.write');
  const ri = env.events.indexOf('clipboard.readText');
  assert.ok(wi >= 0 && ri > wi);
});

test('createCopyClickHandler：上报请求失败不影响复制成功与提示', async () => {
  const env = createEnvironment('standard-chrome');
  let notified = null;
  const handler = createCopyClickHandler({
    env: env.env,
    reportRequest: async () => { throw new Error('network down'); },
    onResult: (r) => { notified = r; },
  });
  const result = await handler.handleClick({}, CANONICAL_CONTENT);
  assert.equal(result.ok, true);
  assert.equal(notified.ok, true);
});

// ---------- 场景对照引擎 ----------

test('runTimingComparison：同步接线被手势闸门接受，请求回调反例被拒', async () => {
  const t = await runTimingComparison();
  assert.equal(t.bound, 1);
  assert.equal(t.correct.writeDepthMicrotasks, 0);
  assert.equal(t.correct.gestureAccepted, true);
  assert.equal(t.correct.ok, true);
  assert.equal(t.buggy.gestureAccepted, false);
  assert.equal(t.buggy.ok, false);
  assert.equal(t.buggy.reason, 'write_rejected');
  assert.ok(t.correct.eventOrder.includes('request:dispatch'));
});

test('runStrategyWorkload：目标环境两者都成功，现代零副作用、降级有副作用', async () => {
  const runs = await runStrategyWorkload({ trials: 3 });
  assert.equal(runs.length, 2);
  const modern = runs.find((r) => r.key === 'async-clipboard');
  const selection = runs.find((r) => r.key === 'selection-execCommand');
  assert.equal(modern.successRate, 1);
  assert.equal(modern.sideEffectScore, 0);
  assert.equal(selection.successRate, 1);
  assert.equal(selection.sideEffectScore, 18);
  assert.deepEqual(Object.keys(selection.effectKinds).sort(), [
    'hidden_element_created', 'hidden_element_removed', 'selection_replaced', 'selection_restored',
  ]);
  assert.ok(modern.perTrial.every((t) => t.signature === modern.perTrial[0].signature));
});

test('rankRuns：成功率相同按副作用升序，现代排第一', async () => {
  const runs = await runStrategyWorkload({ trials: 2 });
  const ranked = rankRuns(runs);
  assert.equal(ranked[0].key, 'async-clipboard');
  assert.equal(ranked[1].key, 'selection-execCommand');
});

test('runsAreDeterministic：独立两遍回放签名完全一致', async () => {
  const d = await runsAreDeterministic({ trials: 2 });
  assert.equal(d.length, 2);
  assert.ok(d.every((r) => r.identical));
  assert.match(d[0].signature, /^fnv1a-[0-9a-f]{8}$/);
});

test('copySameContentTwice：同一段内容两次复制同样结果', async () => {
  const t = await copySameContentTwice();
  assert.equal(t.identical, true);
  assert.equal(t.via, 'async-clipboard');
  assert.match(t.signature, /^fnv1a-[0-9a-f]{8}$/);
});

test('runEnvironmentMatrix：五种剖面 × 两种实现的关键单元格', async () => {
  const rows = await runEnvironmentMatrix();
  assert.equal(rows.length, ENV_PROFILES.length * 2);
  const cell = (profile, strategy) => rows.find((r) => r.profileId === profile && r.strategy === strategy);

  assert.equal(cell('standard-chrome', 'modern').reportedOk, true);
  assert.equal(cell('standard-chrome', 'selection').reportedOk, true);

  const sm = cell('silent-restricted', 'modern');
  assert.equal(sm.reportedOk, false);
  assert.equal(sm.reason, 'readback_mismatch');
  assert.equal(sm.groundTruthMatch, false);
  const ss = cell('silent-restricted', 'selection');
  assert.equal(ss.groundTruthMatch, true);

  const pd = cell('permission-denied', 'modern');
  assert.equal(pd.reportedOk, false);
  assert.equal(pd.reason, 'write_rejected');

  const lm = cell('legacy-no-async', 'modern');
  assert.equal(lm.reportedOk, false);
  assert.equal(lm.reason, 'no_clipboard_api');
  assert.equal(cell('legacy-no-async', 'selection').groundTruthMatch, true);

  assert.equal(cell('locked-down', 'modern').reportedOk, false);
  assert.equal(cell('locked-down', 'selection').reportedOk, false);
  assert.equal(cell('locked-down', 'selection').reason, 'exec_failed');
});

test('buildThreeConclusions：三个结论都在容差内且数值明确', async () => {
  const timing = await runTimingComparison();
  const workload = await runStrategyWorkload({ trials: 4 });
  const matrix = await runEnvironmentMatrix();
  const c = buildThreeConclusions({ timing, workloadRuns: workload, matrix });
  assert.equal(c.length, 3);
  assert.deepEqual(c.map((x) => x.id), ['timing', 'formats', 'verdict']);
  assert.equal(c[0].value, 0);
  assert.equal(c[0].referenceBound, 1);
  assert.equal(c[1].value, 2);
  assert.deepEqual(c[1].mimeTypes, [MIME_PLAIN, MIME_HTML]);
  assert.equal(c[1].plainMandatory, true);
  assert.equal(c[2].workloadSuccessRate, 1);
  assert.equal(c[2].silentRejectCaught, true);
  assert.ok(c.every((x) => x.withinTolerance));
});

// ---------- 可运行报告脚本本身：退出码 0 且输出关键结论 ----------

test('clipboard-compare 报告脚本运行成功并给出排序与确定性行', () => {
  const stdout = execFileSync(process.execPath, ['clipboard/bench/clipboard-compare.mjs'], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 60000,
  });
  assert.ok(stdout.includes('全部断言通过 ✔'));
  assert.ok(stdout.includes('choice=async-clipboard'));
  assert.ok(stdout.includes('rank=1 key=async-clipboard successRate=1.00 sideEffectScore=0'));
  assert.ok(stdout.includes('determinism async-clipboard'));
  assert.ok(stdout.includes('identical=true'));
  assert.ok(stdout.includes('静默拒绝反例被读回抓出：是'));
});
