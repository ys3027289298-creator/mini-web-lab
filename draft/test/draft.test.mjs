
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createDraftManager,
  createMemoryKV,
  createMemoryAttachmentStore,
  maxDraftCount,
  textBytes,
  splitDraft,
  reassembleDraft,
  draftKey,
  parseDraftKey,
  isDraftKey,
  QuotaExceededError,
} from '../src/draft.mjs';
import { createForm } from '../../form/src/form.mjs';

function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, tick: (ms = 1) => { t += ms; return t; } };
}

const nextTick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

async function makeManager(opts = {}) {
  const c = opts.clock ?? clock();
  const kv = opts.kv ?? createMemoryKV();
  const attachments = createMemoryAttachmentStore();
  const m = createDraftManager({
    formId: 'f1',
    tabId: opts.tabId ?? 'tab-a',
    kv,
    attachments,
    now: c.now,
    debounceMs: opts.debounceMs ?? 2,
    maxDrafts: opts.maxDrafts,
    quotaBytes: opts.quotaBytes,
    bytesPerDraft: opts.bytesPerDraft,
    attachmentFields: opts.attachmentFields,
    onError: opts.onError,
  });
  return { m, kv, attachments, c };
}

const blob = async (b) => new Uint8Array(await b.arrayBuffer());

// ---------- 三个数之一：清理条数上界 ----------
test('清理上界：5MiB / 20KiB 再留一半余量 = 128（对照 125，误差内）', () => {
  const n = maxDraftCount();
  assert.equal(n, 128);
  assert.ok(Math.abs(n - 125) / 125 <= 0.2);
});
test('清理上界：按公式推导', () => {
  // 1MiB / 1KiB = 1024 条，留一半 → 512
  assert.equal(maxDraftCount({ quotaBytes: 1024 * 1024, bytesPerDraft: 1024 }), 512);
});
test('清理上界：至少保留 1 条', () => {
  assert.equal(maxDraftCount({ quotaBytes: 10, bytesPerDraft: 1024 }), 1);
});

test('文本大小按 UTF-16 码元计费', () => {
  assert.equal(textBytes('ab'), 8);   // JSON.stringify 带引号："ab" → 4 码元 × 2
  assert.equal(textBytes('😀'), 8);   // "😀"：引号 + 增补平面两个码元 + 引号 → 4 码元 × 2
});

// ---------- 三个数之一：分层方案 ----------
test('split/reassemble：附件换 id 占位，往返还原同样的内容', async () => {
  const f1 = new Blob([new Uint8Array([1, 2, 3])], { type: 'application/pdf' });
  const f2 = new Blob([new Uint8Array([9])], { type: 'image/png' });
  const values = { name: '张三', intro: '长文本', files: [f1, f2], avatar: f1 };
  const { text, attachments } = splitDraft(values, ['files', 'avatar']);
  assert.equal(typeof text.avatar, 'string');
  assert.ok(Array.isArray(text.files));
  assert.equal(text.files.length, 2);
  assert.equal(attachments.length, 3); // 同一 blob 在两个字段各占一条
  assert.equal(text.name, '张三');
  const back = reassembleDraft(text, attachments);
  assert.equal(back.name, '张三');
  assert.deepEqual(await blob(back.avatar), await blob(f1));
  assert.deepEqual(await blob(back.files[0]), await blob(f1));
  assert.deepEqual(await blob(back.files[1]), await blob(f2));
});

test('未声明附件字段时自动识别 Blob', () => {
  const f = new Blob([new Uint8Array([1])]);
  const { text, attachments } = splitDraft({ a: 1, file: f });
  assert.equal(text.a, 1);
  assert.equal(attachments.length, 1);
  assert.equal(attachments[0].field, 'file');
  assert.equal(typeof text.file, 'string');
});

test('附件缺失时保留 id 占位并可识别', () => {
  const { text, attachments } = splitDraft({ file: new Blob([new Uint8Array([1])]) });
  const back = reassembleDraft(text, []); // 附件层读不回来
  assert.equal(back.file, text.file);
  assert.equal(typeof back.file, 'string');
});

test('草稿键带标签页标识，索引键不被当成草稿键', () => {
  const k = draftKey('form-1', 'tab-1');
  assert.deepEqual(parseDraftKey(k), { formId: 'form-1', tabId: 'tab-1' });
  assert.equal(isDraftKey(k), true);
  assert.equal(isDraftKey('draft:index'), false);
});

// ---------- 保存与恢复 ----------
test('文本防抖落盘，未到时间 kv 里没有，flushText 同步刷入', async () => {
  const { m, kv } = await makeManager({ debounceMs: 10_000 });
  m.save({ a: '1' });
  assert.equal(kv.getItem(m.key), null); // 防抖窗口内还没写
  assert.equal(m.flushText(), true);
  const rec = JSON.parse(kv.getItem(m.key));
  assert.equal(rec.text.a, '1');
  assert.ok(rec.at > 0);
});

test('同一份数据存两次读回内容相同；改过之后读回最新', async () => {
  const { m } = await makeManager();
  const values = { a: 1, b: 'x' };
  m.save(values); m.save(values);
  await nextTick();
  const r1 = await m.restore();
  assert.deepEqual(r1.values, values);

  m.save({ a: 2, b: 'x' });
  await nextTick();
  const r2 = await m.restore();
  assert.deepEqual(r2.values, { a: 2, b: 'x' });
});

test('带附件的完整往返：文本进 kv，附件进附件库，读回内容一致', async () => {
  const { m, kv, attachments } = await makeManager({ attachmentFields: ['file'] });
  const f = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/png' });
  m.save({ name: '李四', file: f });
  await m.flush();

  // 文本层里只有 id，没有 base64，不会撑爆 localStorage 配额
  const rec = JSON.parse(kv.getItem(m.key));
  assert.equal(rec.text.name, '李四');
  assert.equal(typeof rec.text.file, 'string');
  assert.ok(!kv.getItem(m.key).includes('base64'));
  const stored = await attachments.get(rec.attachmentIds[0]);
  assert.deepEqual(await blob(stored), new Uint8Array([1, 2, 3, 4]));

  const r = await m.restore();
  assert.equal(r.name, undefined);
  assert.equal(r.values.name, '李四');
  assert.equal(r.missingAttachments.length, 0);
  assert.deepEqual(await blob(r.values.file), new Uint8Array([1, 2, 3, 4]));

  // 二次恢复仍然完整：组装不得污染 kv 里的原始记录
  const rAgain = await m.restore();
  assert.deepEqual(await blob(rAgain.values.file), new Uint8Array([1, 2, 3, 4]));
});

test('多附件数组字段往返，且不污染原记录', async () => {
  const { m } = await makeManager({ attachmentFields: ['files'] });
  const f1 = new Blob([new Uint8Array([1])]);
  const f2 = new Blob([new Uint8Array([2, 3])]);
  m.save({ note: 'n', files: [f1, f2] });
  await m.flush();
  const r = await m.restore();
  assert.equal(r.values.note, 'n');
  assert.deepEqual(await blob(r.values.files[0]), new Uint8Array([1]));
  assert.deepEqual(await blob(r.values.files[1]), new Uint8Array([2, 3]));
});

test('附件没存完就被关掉：文本已在本地，恢复时报告缺失附件', async () => {
  const kv = createMemoryKV();
  // 附件库写入永远失败：模拟页面在 IndexedDB 异步完成前被销毁
  const attachments = {
    put: async () => { throw new Error('page destroyed'); },
    get: async () => undefined,
    delete: async () => {},
    deleteMany: async () => {},
    keys: async () => [],
  };
  const errors = [];
  const c = clock();
  const m = createDraftManager({
    formId: 'f1', tabId: 'tab-a', kv, attachments, now: c.now,
    debounceMs: 2, onError: (e) => errors.push(e),
  });
  m.save({ name: '王五', file: new Blob([new Uint8Array([7])]) });
  m.flushText(); // 模拟 pagehide：只刷文本，不等附件
  const r = await m.restore();
  assert.equal(r.values.name, '王五');
  assert.equal(r.missingAttachments.length, 1);
  assert.equal(typeof r.values.file, 'string'); // 占位 id 保留
  assert.equal(errors[0].message, 'page destroyed');
});

// ---------- 三个数之一：保存时机 / 卸载 ----------
test('bindUnload：pagehide 回调里同步刷文本，不依赖异步完成', () => {
  const handlers = {};
  const target = {
    addEventListener: (type, fn) => { handlers[type] = fn; },
    removeEventListener: (type) => { delete handlers[type]; },
  };
  const kv = createMemoryKV();
  const m = createDraftManager({
    formId: 'f1', tabId: 'tab-a',
    kv, attachments: createMemoryAttachmentStore(),
    debounceMs: 10_000,
  });
  const unbind = m.bindUnload(target);
  m.save({ a: 1 });
  assert.equal(kv.getItem(m.key), null); // 防抖窗口内尚未写
  handlers.pagehide();
  // 同步可见：事件处理返回前记录已落盘，没等任何异步
  assert.deepEqual(JSON.parse(kv.getItem(m.key)).text, { a: 1 });
  assert.notEqual(m.lastSavedAt, 0);
  unbind();
  assert.equal(handlers.pagehide, undefined);
});

// ---------- 多标签页反例 ----------
test('两个标签页各写各的键，互不覆盖', async () => {
  const kv = createMemoryKV();
  const attachments = createMemoryAttachmentStore();
  const c = clock();
  const m1 = createDraftManager({ formId: 'f1', tabId: 'tab-1', kv, attachments, now: c.now, debounceMs: 2 });
  const m2 = createDraftManager({ formId: 'f1', tabId: 'tab-2', kv, attachments, now: c.now, debounceMs: 2 });
  m1.save({ v: 'first' });
  await nextTick();
  c.tick(10);
  m2.save({ v: 'second' });
  await nextTick();
  assert.notEqual(m1.key, m2.key);
  const r1 = await m1.restore();
  assert.equal(r1.values.v, 'second'); // 恢复按时间戳取最新
  assert.equal(r1.fromOtherTab, true);
  assert.equal(r1.tabId, 'tab-2');
  // 先写的那份仍然存在，没有被覆盖
  assert.deepEqual(JSON.parse(kv.getItem(m1.key)).text, { v: 'first' });
  assert.equal(m1.listDrafts().length, 2);
});

test('同时间戳并列时本标签页优先', async () => {
  const { m, kv, attachments } = await makeManager({ tabId: 'tab-a' });
  const m2 = createDraftManager({
    formId: 'f1', tabId: 'tab-b', kv, attachments,
    now: () => 5000, debounceMs: 2,
  });
  m.save({ v: 'a' });
  await nextTick();
  m2.save({ v: 'b' });
  await nextTick();
  const r = await m.restore();
  assert.equal(r.values.v, 'a');
});

// ---------- 清理：最近 N 条滚动 ----------
test('超过上界按最近 N 条滚动淘汰，被淘汰草稿的附件一并删除', async () => {
  const kv = createMemoryKV();
  const attachments = createMemoryAttachmentStore();
  const c = clock();
  const managers = [1, 2, 3, 4].map((i) => createDraftManager({
    formId: 'f1', tabId: `tab-${i}`, kv, attachments, now: c.now,
    debounceMs: 1, maxDrafts: 3, attachmentFields: ['file'],
  }));
  for (const m of managers) {
    m.save({ n: m.tabId, file: new Blob([new Uint8Array([m.tabId.length])]) });
    m.flushText();
    c.tick(10);
  }
  await Promise.all(managers.map((m) => m.flush()));
  assert.equal(kv.getItem(draftKey('f1', 'tab-1')), null); // 最旧被淘汰
  assert.ok(kv.getItem(draftKey('f1', 'tab-4')));
  assert.equal(managers[0].listDrafts().length, 3);
  const left = await attachments.keys();
  assert.equal(left.length, 3); // tab-1 的附件已清
});

test('预算是全局的：不同表单的草稿共用上界', async () => {
  const kv = createMemoryKV();
  const attachments = createMemoryAttachmentStore();
  const c = clock();
  const mk = (formId, tabId) => createDraftManager({
    formId, tabId, kv, attachments, now: c.now, debounceMs: 1, maxDrafts: 2,
  });
  mk('f1', 'a').save({ x: 1 });
  c.tick(10);
  const m2 = mk('f2', 'b'); m2.save({ x: 2 }); m2.flushText();
  c.tick(10);
  const m3 = mk('f3', 'c'); m3.save({ x: 3 }); m3.flushText();
  const index = JSON.parse(kv.getItem('draft:index'));
  assert.equal(index.length, 2);
  assert.deepEqual(index.map((r) => r.tabId).sort(), ['b', 'c']);
});

// ---------- 配额失败不再静默 ----------
test('localStorage 配额报错：淘汰一条旧草稿后重试成功', async () => {
  const errors = [];
  const kv = createMemoryKV({ quotaBytes: 900 }); // 按 UTF-16 字节：够放一条小记录，不够两条
  const attachments = createMemoryAttachmentStore();
  const c = clock();
  const m1 = createDraftManager({
    formId: 'f1', tabId: 'tab-1', kv, attachments, now: c.now,
    debounceMs: 1, maxDrafts: 99, onError: (e) => errors.push(e),
  });
  m1.save({ a: 'x'.repeat(30) });
  assert.equal(m1.flushText(), true);
  const usedAfterFirst = JSON.stringify(kv.keys().map((k) => kv.getItem(k))).length * 2;
  assert.ok(usedAfterFirst <= 900);
  c.tick(10);
  const m2 = createDraftManager({
    formId: 'f1', tabId: 'tab-2', kv, attachments, now: c.now,
    debounceMs: 1, maxDrafts: 99, onError: (e) => errors.push(e),
  });
  m2.save({ a: 'y'.repeat(120) }); // 与第一条并存必超配额
  assert.equal(m2.flushText(), true); // 淘汰 tab-1 后重试成功
  assert.equal(errors.length, 0);
  const r = await m2.restore();
  assert.equal(r.values.a, 'y'.repeat(120));
  assert.equal(kv.getItem(draftKey('f1', 'tab-1')), null);
});

test('没有可淘汰对象时失败收敛到 onError，不抛异常', async () => {
  const errors = [];
  const kv = createMemoryKV({ quotaBytes: 10 });
  const m = createDraftManager({
    formId: 'f1', tabId: 'tab-a',
    kv, attachments: createMemoryAttachmentStore(),
    debounceMs: 1, maxDrafts: 99, onError: (e) => errors.push(e),
  });
  m.save({ a: 'x'.repeat(100) });
  assert.equal(m.flushText(), false);
  assert.equal(errors[0].name, 'QuotaExceededError');
  assert.equal(m.lastError.name, 'QuotaExceededError');
});

test('内存适配器确实按配额抛 QuotaExceededError', () => {
  const kv = createMemoryKV({ quotaBytes: 5 });
  assert.throws(() => kv.setItem('k', '123456'), QuotaExceededError);
});

// ---------- 索引损坏兜底 ----------
test('索引丢失时扫描 kv 恢复', async () => {
  const { m, kv } = await makeManager();
  m.save({ a: 1 });
  m.flushText();
  kv.removeItem('draft:index');
  const r = await m.restore();
  assert.equal(r.values.a, 1);
});

// ---------- 删除 ----------
test('discard 删文本、附件并从索引摘除', async () => {
  const { m, kv, attachments } = await makeManager({ attachmentFields: ['file'] });
  m.save({ a: 1, file: new Blob([new Uint8Array([1])]) });
  await m.flush();
  const ids = JSON.parse(kv.getItem(m.key)).attachmentIds;
  await m.discard();
  assert.equal(kv.getItem(m.key), null);
  assert.deepEqual(JSON.parse(kv.getItem('draft:index')), []);
  assert.equal(await attachments.get(ids[0]), undefined);
});

// ---------- 与 form 模块联动 ----------
test('bindAutoSave：表单变更自动防抖存，刷新后恢复同样的值', async () => {
  const kv = createMemoryKV();
  const attachments = createMemoryAttachmentStore();
  const form = createForm({ name: '', age: '' });
  const m = createDraftManager({
    formId: 'f1', tabId: 'tab-a', kv, attachments, debounceMs: 2,
  });
  const unsub = m.bindAutoSave(form);
  assert.equal(typeof unsub, 'function');
  form.onChange('name', '赵六');
  form.onChange('age', 30);
  await nextTick();
  const r = await m.restore();
  assert.deepEqual(r.values, { name: '赵六', age: 30 });
});
