// seal 模块自检（二）：骑缝切分与边距协商、文档哈希与盖章后不可变、按页锁并发、验收预算
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SEAL_METRICS,
  negotiatePrintMargins,
  computeBindingY,
  splitCrossPageSeal,
  fitScale,
  sha256Hex,
  canonicalJSON,
  pageContentHash,
  documentHash,
  createSealRecord,
  verifyDocument,
  planReseal,
  guardPostSealMutation,
  executeReseal,
  createPageLockManager,
  lockHoldForSeal,
  createPageSealStore,
  sealQualityReport,
} from '../src/seal.mjs';

const PAGE = { width: 600, height: 800 };
const SEAL = { width: 100, height: 100 };

// ---------- 打印边距协商 ----------

test('协商先用打印端最小边距：100 的章在默认能力下不缩', () => {
  const n = negotiatePrintMargins({ page: PAGE, seal: SEAL });
  assert.equal(n.effectiveMargin, 10);
  assert.equal(n.scale, 1);
  assert.equal(n.shrunk, false);
  assert.equal(n.negotiatedBy, 'min_margin_first');
});

test('客户端边距与打印端不同时以打印端能力为准；客户端低于硬下限被标记', () => {
  const n1 = negotiatePrintMargins({ clientMargin: 40, printer: { minMargin: 12, maxMargin: 72 }, page: PAGE, seal: SEAL });
  assert.equal(n1.effectiveMargin, 12);
  assert.equal(n1.clientBelowPrinterMin, false);
  const n2 = negotiatePrintMargins({ clientMargin: 5, printer: { minMargin: 12, maxMargin: 72 }, page: PAGE, seal: SEAL });
  assert.equal(n2.effectiveMargin, 12);
  assert.equal(n2.clientBelowPrinterMin, true);
});

test('最小边距下放不下时「不够再缩」：超大章按可用盒缩放且结果放得下', () => {
  const big = { width: 2000, height: 100 };
  const n = negotiatePrintMargins({ printer: { minMargin: 10, maxMargin: 72 }, page: PAGE, seal: big });
  assert.equal(n.shrunk, true);
  assert.equal(n.negotiatedBy, 'min_margin_then_shrink_seal');
  assert.ok(n.scale < 1 && n.scale > 0);
  assert.equal(n.scale, fitScale(PAGE, big, 10));
  const r = splitCrossPageSeal({ seal: big, page: PAGE, printer: { minMargin: 10, maxMargin: 72 } });
  assert.equal(r.ok, true);
  for (const p of r.parts) {
    const rc = p.rect;
    assert.ok(rc.x >= 0 && rc.y >= 0);
    assert.ok(rc.x + rc.width <= PAGE.width + 1e-9);
    assert.ok(rc.y + rc.height <= PAGE.height + 1e-9);
  }
  assert.equal(r.parts[0].rect.y, r.parts[1].rect.y);
});

test('fitScale 取高与半宽约束的最小值', () => {
  assert.equal(fitScale(PAGE, { width: 100, height: 100 }, 10), 1);
  // 半宽约束：seal.width*s/2 <= 580 → s <= 1160/2000 = 0.58
  assert.ok(Math.abs(fitScale(PAGE, { width: 2000, height: 100 }, 10) - 0.58) < 1e-9);
});

// ---------- 装订线纵向偏移 ----------

test('纵向偏移由装订线锚点定出：居中/顶部/比例/绝对 y', () => {
  assert.equal(computeBindingY({ pageHeight: 800, sealHeight: 100, margin: 0, binding: { position: 'center' } }).y, 350);
  assert.equal(computeBindingY({ pageHeight: 800, sealHeight: 100, margin: 0, binding: { position: 'top' } }).y, 46);
  assert.equal(computeBindingY({ pageHeight: 800, sealHeight: 100, margin: 0, binding: { position: 0.25 } }).y, 150);
  assert.equal(computeBindingY({ pageHeight: 800, sealHeight: 100, margin: 0, binding: { y: 300 } }).y, 250);
});

test('装订线偏移被协商边距的可印盒夹回', () => {
  const r = computeBindingY({ pageHeight: 800, sealHeight: 100, margin: 10, binding: { y: 790 } });
  assert.equal(r.y, 690); // 800 - 10 - 100
  assert.equal(r.clamped, true);
});

// ---------- 骑缝切分 ----------

test('骑缝必须两页，单页返回 need_two_pages；非法章尺寸被拒', () => {
  assert.equal(splitCrossPageSeal({ seal: SEAL, page: PAGE, pageCount: 1 }).reason, 'need_two_pages');
  assert.equal(splitCrossPageSeal({ seal: { width: 0, height: 100 }, page: PAGE }).reason, 'invalid_seal');
});

test('spread 模型：整章切两半，分别落在第 1 页右缘与第 2 页左缘，纵向偏移一致', () => {
  const r = splitCrossPageSeal({ seal: SEAL, page: PAGE, margin: 0, binding: { position: 'center' } });
  assert.equal(r.ok, true);
  assert.equal(r.parts.length, 2);
  const [p1, p2] = r.parts;
  assert.equal(p1.page, 1);
  assert.equal(p1.edge, 'right');
  assert.equal(p1.rect.width, 50);
  assert.equal(p1.rect.height, 100);
  assert.ok(Math.abs((p1.rect.x + p1.rect.width) - PAGE.width) < 1e-9, '右半? 左半贴第1页右缘');
  assert.equal(p1.source.x, 0);
  assert.equal(p1.source.width, 50);
  assert.equal(p2.page, 2);
  assert.equal(p2.edge, 'left');
  assert.equal(p2.rect.width, 50);
  assert.equal(p2.rect.x, 0, '右半贴第2页左缘');
  assert.equal(p2.source.x, 50);
  // 关键不变量：两半纵向偏移必须一致
  assert.equal(p1.rect.y, p2.rect.y);
  assert.equal(r.pageOffsets['1'], r.pageOffsets['2']);
  assert.equal(r.registration.identical, true);
  assert.equal(p1.rect.y, 350);
});

test('带协商边距时两半按可印边界内缩，边距影响坐标', () => {
  const r = splitCrossPageSeal({ seal: SEAL, page: PAGE, binding: { position: 'center' } }); // 默认协商 min=10
  const [p1, p2] = r.parts;
  assert.ok(Math.abs((p1.rect.x + p1.rect.width) - (PAGE.width - 10)) < 1e-9);
  assert.equal(p2.rect.x, 10);
  assert.equal(p1.rect.y, p2.rect.y);
});

test('stacked 叠页模型：两半都在各自页的同一侧（右缘）', () => {
  const r = splitCrossPageSeal({ seal: SEAL, page: PAGE, margin: 0, layout: 'stacked' });
  assert.equal(r.parts[0].edge, 'right');
  assert.equal(r.parts[1].edge, 'right');
  assert.equal(r.parts[0].rect.x, r.parts[1].rect.x);
  assert.equal(r.parts[0].source.x, 0);
  assert.equal(r.parts[1].source.x, 50);
});

test('同一份合同盖两次：切分结果与页码偏移完全相同（确定性）', () => {
  const input = { seal: { width: 120, height: 90 }, page: PAGE, clientMargin: 28, printer: { minMargin: 12, maxMargin: 60 }, binding: { position: 0.37 }, layout: 'spread' };
  const r1 = splitCrossPageSeal(input);
  const r2 = splitCrossPageSeal(input);
  assert.deepEqual(r1, r2);
  assert.deepEqual(r1.pageOffsets, r2.pageOffsets);
  assert.equal(r1.parts[0].rect.y, r1.parts[1].rect.y);
});

// ---------- 哈希与盖章后不可变 ----------

test('SHA-256 与标准向量一致（验签端可互通）', () => {
  assert.equal(sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(sha256Hex('一批电子合同').length, 64);
});

test('canonicalJSON 对键顺序不敏感、数组保序', () => {
  assert.equal(canonicalJSON({ a: 1, b: 2 }), canonicalJSON({ b: 2, a: 1 }));
  assert.equal(canonicalJSON({ a: 1, b: 2 }), '{"a":1,"b":2}');
  assert.equal(canonicalJSON([1, 2, 3]), '[1,2,3]');
});

test('页面内容哈希对内容敏感、对对象键顺序不敏感；附着印章不影响内容哈希', () => {
  const p1 = { id: 'p1', content: { amount: 100, currency: 'CNY' } };
  const p2 = { id: 'p1', content: { currency: 'CNY', amount: 100 } };
  assert.equal(pageContentHash(p1), pageContentHash(p2));
  const p3 = { id: 'p1', content: { amount: 200, currency: 'CNY' } };
  assert.notEqual(pageContentHash(p1), pageContentHash(p3));
});

test('文档哈希覆盖页序：同样三页调序后哈希变化（事故根因）', () => {
  const pages = [
    { id: 'p1', content: { a: 1 } },
    { id: 'p2', content: { b: 2 } },
    { id: 'p3', content: { c: 3 } },
  ];
  const h1 = documentHash({ pages });
  const h2 = documentHash({ pages: [pages[1], pages[0], pages[2]] });
  assert.notEqual(h1, h2);
});

function buildContract() {
  return {
    id: 'contract-1',
    pages: [
      { id: 'p1', content: { title: '合同', amount: '100000' } },
      { id: 'p2', content: { signature: '签章栏', date: '2026-12-07' } },
      { id: 'p3', content: { appendix: '附件' } },
    ],
  };
}

test('盖章记录自验通过；改内容/调页序/删页/加页都验签失败', () => {
  const doc = buildContract();
  const record = createSealRecord(doc, { sealedBy: '甲' });
  assert.equal(verifyDocument(doc, record).valid, true);

  const contentChanged = { pages: doc.pages.map((p) => (p.id === 'p1' ? { ...p, content: { ...p.content, amount: '999999' } } : p)) };
  const v1 = verifyDocument(contentChanged, record);
  assert.equal(v1.valid, false);
  assert.ok(v1.changedPages.some((c) => c.id === 'p1' && c.reason === 'content_changed'));

  const reordered = { pages: [doc.pages[1], doc.pages[0], doc.pages[2]] };
  const v2 = verifyDocument(reordered, record);
  assert.equal(v2.valid, false);
  assert.equal(v2.orderChanged, true);

  const removed = { pages: [doc.pages[0], doc.pages[1]] };
  const v3 = verifyDocument(removed, record);
  assert.equal(v3.valid, false);
  assert.ok(v3.changedPages.some((c) => c.id === 'p3' && c.reason === 'page_removed'));

  const added = { pages: [...doc.pages, { id: 'p4', content: { note: '补充' } }] };
  const v4 = verifyDocument(added, record);
  assert.equal(v4.valid, false);
  assert.ok(v4.changedPages.some((c) => c.id === 'p4' && c.reason === 'page_added'));
});

test('守卫：盖章后未改动放行；任何结构/内容改动被拒绝并给出重盖规划', () => {
  const doc = buildContract();
  const record = createSealRecord(doc);
  assert.equal(guardPostSealMutation(doc, record).allowed, true);
  const mutated = { pages: doc.pages.map((p) => (p.id === 'p2' ? { ...p, content: { ...p.content, date: '2026-12-08' } } : p)) };
  const g = guardPostSealMutation(mutated, record);
  assert.equal(g.allowed, false);
  assert.equal(g.reason, 'sealed_document_immutable');
  assert.equal(g.plan.plan, 'reseal_affected_only');
});

test('重盖规划按页面内容哈希只识别受影响页：改 p2 只重盖 p2', () => {
  const doc = buildContract();
  const record = createSealRecord(doc);
  const mutated = { pages: doc.pages.map((p) => (p.id === 'p2' ? { ...p, content: { ...p.content, date: '2026-12-08' } } : p)) };
  const plan = planReseal(mutated, record);
  assert.equal(plan.needReseal, true);
  assert.deepEqual(plan.affectedIds, ['p2']);
  assert.deepEqual(plan.unchangedPages.sort(), ['p1', 'p3']);
  assert.ok(plan.affectedPages[0].reasons.includes('content_changed'));
});

test('调页序时位置变化的页都进入重盖范围，且 orderChanged 为真', () => {
  const doc = buildContract();
  const record = createSealRecord(doc);
  const reordered = { pages: [doc.pages[1], doc.pages[0], doc.pages[2]] };
  const plan = planReseal(reordered, record);
  assert.equal(plan.orderChanged, true);
  assert.deepEqual(plan.affectedIds, ['p1', 'p2']);
  assert.ok(plan.affectedPages.every((p) => p.reasons.includes('position_changed')));
});

test('删页/加页分别上报 removed/added 且仍需重盖', () => {
  const doc = buildContract();
  const record = createSealRecord(doc);
  const removedPlan = planReseal({ pages: doc.pages.slice(0, 2) }, record);
  assert.deepEqual(removedPlan.removedPages, ['p3']);
  assert.equal(removedPlan.needReseal, true);
  const addedPlan = planReseal({ pages: [...doc.pages, { id: 'p4', content: {} }] }, record);
  assert.deepEqual(addedPlan.addedPages, ['p4']);
  assert.deepEqual(addedPlan.affectedIds, ['p4']);
});

test('executeReseal 只对受影响页调用重盖函数，并产出可自验的新记录', () => {
  const doc = buildContract();
  const record = createSealRecord(doc);
  const mutated = { pages: doc.pages.map((p) => (p.id === 'p2' ? { ...p, content: { ...p.content, date: '2026-12-08' } } : p)) };
  const calls = [];
  const out = executeReseal(mutated, record, (pageId) => {
    calls.push(pageId);
    return { resealed: true, at: 'now' };
  });
  assert.deepEqual(calls, ['p2']);
  assert.deepEqual(out.resealedPages, ['p2']);
  assert.equal(out.sealsApplied.p2.resealed, true);
  assert.equal(out.verify.valid, true);
  assert.notEqual(out.record.sealedHash, record.sealedHash);
  // 旧记录对应的旧哈希仍然可识别这次变更
  assert.equal(verifyDocument(mutated, record).valid, false);
});

test('executeReseal 支持 {pageId: spec} 映射形式', () => {
  const doc = buildContract();
  const record = createSealRecord(doc);
  const mutated = { pages: doc.pages.map((p) => (p.id === 'p1' ? { ...p, content: { ...p.content, amount: '1' } } : p)) };
  const out = executeReseal(mutated, record, { p1: { sealId: 'new-seal' } });
  assert.deepEqual(out.resealedPages, ['p1']);
  assert.equal(out.sealsApplied.p1.sealId, 'new-seal');
  assert.equal(out.verify.valid, true);
});

// ---------- 按页锁与并发盖章 ----------

test('页锁互斥：同页第二个获取者被拒，持有者才能释放', () => {
  const lm = createPageLockManager();
  const a = lm.acquire('p1', { owner: 'alice' });
  assert.equal(a.ok, true);
  const b = lm.acquire('p1', { owner: 'bob' });
  assert.equal(b.ok, false);
  assert.equal(b.reason, 'locked');
  assert.equal(lm.heldBy('p1'), 'alice');
  assert.equal(lm.release('p1', 'not-the-token').ok, false);
  assert.equal(lm.release('p1', a.token).ok, true);
  assert.equal(lm.acquire('p1', { owner: 'bob' }).ok, true);
});

test('锁粒度是页：不同页互不阻塞', () => {
  const lm = createPageLockManager();
  assert.equal(lm.acquire('p1').ok, true);
  assert.equal(lm.acquire('p2').ok, true);
  assert.equal(lm.isLocked('p1'), true);
  assert.equal(lm.isLocked('p2'), true);
});

test('锁 TTL 到期后可被重新获取（时钟可注入，测试不依赖真实等待）', () => {
  let now = 1000;
  const lm = createPageLockManager({ clock: () => now });
  lm.acquire('p1', { ttlMs: 50 });
  assert.equal(lm.isLocked('p1', now + 49), true);
  assert.equal(lm.isLocked('p1', now + 51), false); // 过期被回收
  assert.equal(lm.acquire('p1', { ttlMs: 10 }).ok, true);
});

test('锁持有时间由一次盖章耗时定出（duration + 兜底宽限）', () => {
  assert.equal(lockHoldForSeal(30), 80);
  assert.equal(lockHoldForSeal(100, { graceMs: 10 }), 110);
  assert.ok(lockHoldForSeal(25) >= 25);
});

test('两个审批人同时盖同一页：页锁串行化，两枚章都留下（修复丢失更新）', async () => {
  const store = createPageSealStore();
  const results = await Promise.all([
    store.sealPage('p1', { id: 'seal-A' }, { owner: 'alice', durationMs: 25 }),
    store.sealPage('p1', { id: 'seal-B' }, { owner: 'bob', durationMs: 25 }),
  ]);
  assert.ok(results.every((r) => r.ok), '两次盖章都成功');
  const seals = store.getSeals('p1');
  assert.equal(seals.length, 2);
  assert.deepEqual(seals.map((s) => s.id), ['seal-A', 'seal-B']);
  assert.deepEqual(seals.map((s) => s.owner), ['alice', 'bob']);
  assert.equal(store.lockManager.isLocked('p1'), false, '临界区结束后锁已释放');
});

test('不同页并发盖章互不等待，各自落章', async () => {
  const store = createPageSealStore();
  const results = await Promise.all([
    store.sealPage('p1', { id: 'seal-p1' }, { owner: 'alice', durationMs: 15 }),
    store.sealPage('p2', { id: 'seal-p2' }, { owner: 'bob', durationMs: 15 }),
  ]);
  assert.ok(results.every((r) => r.ok));
  assert.equal(store.count('p1'), 1);
  assert.equal(store.count('p2'), 1);
  assert.equal(store.getSeals('p1')[0].id, 'seal-p1');
  assert.equal(store.getSeals('p2')[0].id, 'seal-p2');
});

test('withLock 抛错时锁仍在 finally 中释放', async () => {
  const lm = createPageLockManager();
  await assert.rejects(
    lm.withLock('p9', async () => { throw new Error('boom'); }, { waitTimeoutMs: 100 }),
    /boom/,
  );
  assert.equal(lm.isLocked('p9'), false);
});

// ---------- 验收预算：三项误差 ≤ 两成 + 双盖同偏移 ----------

test('质量报告：推荐位/骑缝切分/不可变三项误差均不超过两成，且双盖偏移一致', () => {
  const q = sealQualityReport();
  assert.equal(q.allPass, true);
  assert.ok(q.budgets.recommendation.error <= SEAL_METRICS.tolerance);
  assert.equal(q.budgets.recommendation.deterministic, true);
  assert.ok(q.budgets.crossSplit.error <= SEAL_METRICS.tolerance);
  assert.equal(q.budgets.crossSplit.doubleSealSameOffset, true);
  assert.ok(q.budgets.immutability.error <= SEAL_METRICS.tolerance);
  assert.equal(q.budgets.immutability.missed, 0);
  assert.equal(q.strategy.winner, 'template_recommend');
  // 选中路线的模拟出错率本身也落在两成内
  assert.ok(q.strategy.rates.template_recommend <= SEAL_METRICS.tolerance + 1e-9);
});
