
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  // 既有 API
  targetIndex, moveAcross, placeholder, clampIndex,
  // 结论一：方向与索引修正
  resolveDragDirection, correctedInsertIndex, moveToSlot, applyTargetMove,
  moveBeforeById, describeTargetMove,
  // 结论二：分页与跨页全局索引
  isActuallyPaginated, localToGlobalIndex, globalToPage, paginate,
  resolveCrossPagePolicy, moveAcrossPages,
  // 结论三：版本并发
  checkVersion, createVersionedOrderStore, commitResultSignal,
  // 载荷与选型
  utf8ByteLength, buildFullOrderPayload, buildMovePayload, conflictProfile,
  compareSubmitStrategies, rankSubmitStrategies, chooseSubmitStrategy, compareSubmitTiming,
  // 重放与端到端
  replayDragSequence, replayMoveLog, createSortableList,
} from '../src/sortable.mjs';

const items = ['a', 'b', 'c', 'd'];

// ---------- 既有自检（原样保留） ----------
test('向前插到指定位置', () => {
  assert.equal(targetIndex(items, 2, 0).index, 0);
});
test('向后插时索引左移', () => {
  assert.equal(targetIndex(items, 0, 3).index, 2);
});
test('原地不动', () => {
  assert.equal(targetIndex(items, 1, 1).changed, false);
});
test('越界不变', () => {
  assert.equal(targetIndex(items, 0, 9).reason, 'out_of_range');
});
test('跨列移动从源删除', () => {
  const r = moveAcross(['a', 'b'], ['c'], 0, 1);
  assert.deepEqual(r.source, ['b']);
});
test('跨列移动插入目标', () => {
  const r = moveAcross(['a', 'b'], ['c'], 0, 1);
  assert.deepEqual(r.target, ['c', 'a']);
});
test('源索引非法被拒', () => {
  assert.equal(moveAcross([], ['c'], 0, 0).reason, 'bad_source');
});
test('占位符插入到指定位置', () => {
  const r = placeholder(['a', 'b'], 1, 10);
  assert.equal(r[1].placeholder, true);
});
test('占位后长度加一', () => {
  assert.equal(placeholder(['a'], 0, 5).length, 2);
});
test('索引上限夹住', () => {
  assert.equal(clampIndex(99, 3), 2);
});
test('索引下限夹住', () => {
  assert.equal(clampIndex(-5, 3), 0);
});
test('空列表安全', () => {
  assert.equal(clampIndex(5, 0), 0);
});

// ---------- 结论一：方向由拖拽运动定出，修正规则唯一 ----------

test('方向：指针向下位移判为 down', () => {
  assert.equal(resolveDragDirection({ fromIndex: 0, targetIndex: 1, pointerDeltaY: 24 }), 'down');
});
test('方向：指针向上位移判为 up', () => {
  assert.equal(resolveDragDirection({ fromIndex: 3, targetIndex: 2, pointerDeltaY: -30 }), 'up');
});
test('方向：无指针信息时才按索引大小回退', () => {
  assert.equal(resolveDragDirection({ fromIndex: 0, targetIndex: 3 }), 'down');
  assert.equal(resolveDragDirection({ fromIndex: 3, targetIndex: 0 }), 'up');
  assert.equal(resolveDragDirection({ fromIndex: 2, targetIndex: 2 }), 'none');
});
test('方向：指针位移为 0 不覆盖索引关系', () => {
  assert.equal(resolveDragDirection({ fromIndex: 0, targetIndex: 3, pointerDeltaY: 0 }), 'down');
});
test('修正式子：向下拖目标索引减一', () => {
  assert.equal(correctedInsertIndex(3, 0, 'down'), 2);
});
test('修正式子：向上拖不减', () => {
  assert.equal(correctedInsertIndex(0, 2, 'up'), 0);
});
test('修正式子：不传方向时按索引关系推导', () => {
  assert.equal(correctedInsertIndex(3, 0), 2);
  assert.equal(correctedInsertIndex(0, 2), 0);
});
test('targetIndex 现在带出方向，且旧断言全部不变', () => {
  assert.equal(targetIndex(items, 0, 3).direction, 'down');
  assert.equal(targetIndex(items, 2, 0).direction, 'up');
  assert.deepEqual(targetIndex(items, 0, 3), { index: 2, changed: true, direction: 'down' });
});

test('moveToSlot：题面复现——a 从 0 拖到 d（原索引3）之前', () => {
  const r = moveToSlot(['a', 'b', 'c', 'd'], 0, 3);
  assert.equal(r.ok, true);
  assert.deepEqual(r.items, ['b', 'c', 'a', 'd']);
  assert.equal(r.insertAt, 2);
  assert.equal(r.direction, 'down');
  assert.equal(r.changed, true);
});
test('moveToSlot：向上拖 c 到 a 之前', () => {
  const r = moveToSlot(['a', 'b', 'c', 'd'], 2, 0);
  assert.deepEqual(r.items, ['c', 'a', 'b', 'd']);
  assert.equal(r.insertAt, 0);
  assert.equal(r.direction, 'up');
});
test('moveToSlot：槽位 n 表示末尾', () => {
  const r = moveToSlot(['a', 'b', 'c', 'd'], 0, 4);
  assert.deepEqual(r.items, ['b', 'c', 'd', 'a']);
  assert.equal(r.insertAt, 3);
});
test('moveToSlot：拖到相邻项的同侧是无变化的', () => {
  // b(索引1) 插到 c(索引2) 之前——它本来就在 c 前面
  const r = moveToSlot(['a', 'b', 'c', 'd'], 1, 2);
  assert.deepEqual(r.items, ['a', 'b', 'c', 'd']);
  assert.equal(r.changed, false);
});
test('moveToSlot：显式方向是修正的权威', () => {
  // 调用方按真实指针运动给出 up（即便索引数字偏大，例如坐标已在移除后体系）
  const r = moveToSlot(['a', 'b', 'c', 'd'], 0, 3, { direction: 'up' });
  assert.equal(r.insertAt, 3); // up 不做 -1
  assert.deepEqual(r.items, ['b', 'c', 'd', 'a']);
});
test('moveToSlot：非法源/槽位被拒且不改动', () => {
  assert.equal(moveToSlot(items, 9, 0).ok, false);
  assert.equal(moveToSlot(items, 0, 9).reason, 'bad_slot');
  assert.equal(moveToSlot('nope', 0, 1).reason, 'not_array');
  const r = moveToSlot(items, 0, 9);
  assert.deepEqual(r.items, items);
});

test('applyTargetMove：placement=after 把项放到悬停项之后', () => {
  const r = applyTargetMove(['a', 'b', 'c', 'd'], 0, 1, { placement: 'after' });
  assert.deepEqual(r.items, ['b', 'a', 'c', 'd']);
  assert.equal(r.slot, 2);
});
test('applyTargetMove：指针方向优先于索引关系', () => {
  const r = applyTargetMove(['a', 'b', 'c', 'd'], 2, 1, { pointerDeltaY: 12 });
  assert.equal(r.direction, 'down'); // 指针实际向下
});
test('applyTargetMove：坏锚点/坏 placement 被拒', () => {
  assert.equal(applyTargetMove(items, 0, 4).reason, 'bad_anchor');
  assert.equal(applyTargetMove(items, 0, 1, { placement: 'middle' }).reason, 'bad_placement');
});

test('moveBeforeById：按稳定 id 移动不受下标错位影响', () => {
  const r = moveBeforeById(['a', 'b', 'c', 'd'], 'a', 'd');
  assert.deepEqual(r.items, ['b', 'c', 'a', 'd']);
});
test('moveBeforeById：beforeId=null 移到末尾', () => {
  const r = moveBeforeById(['a', 'b', 'c'], 'a', null);
  assert.deepEqual(r.items, ['b', 'c', 'a']);
});
test('moveBeforeById：支持对象数组与自定义 idKey', () => {
  const list = [{ uid: 1, v: 'a' }, { uid: 2, v: 'b' }, { uid: 3, v: 'c' }];
  // 把 uid=1 插到 uid=3 之前：原序列中 uid=2 紧贴 uid=3，结果为 [2,1,3]
  const r = moveBeforeById(list, 1, 3, { idKey: 'uid' });
  assert.deepEqual(r.items.map((x) => x.uid), [2, 1, 3]);
});
test('moveBeforeById：找不到 id 返回原因', () => {
  assert.equal(moveBeforeById(['a', 'b'], 'z', 'a').reason, 'moved_not_found');
  assert.equal(moveBeforeById(['a', 'b'], 'a', 'z').reason, 'anchor_not_found');
});

test('describeTargetMove：索引拖拽编译成 id 描述并可原样还原', () => {
  const cases = [
    { from: 0, anchor: 3, placement: 'before' },
    { from: 2, anchor: 0, placement: 'before' },
    { from: 0, anchor: 1, placement: 'after' },
    { from: 2, anchor: 0, placement: 'after' },
    { from: 0, anchor: 3, placement: 'after' }, // 锚点是末项 → beforeId=null
  ];
  for (const c of cases) {
    const desc = describeTargetMove(items, c.from, c.anchor, { placement: c.placement });
    const byIndex = applyTargetMove(items, c.from, c.anchor, { placement: c.placement });
    const byId = moveBeforeById(items, desc.movedId, desc.beforeId);
    assert.deepEqual(byId.items, byIndex.items, `case ${JSON.stringify(c)} desc=${JSON.stringify(desc)}`);
  }
});

// ---------- 结论二：是否真分页 + 全局索引 + 跨页重算 ----------

test('isActuallyPaginated：判据是 pageSize < total', () => {
  assert.equal(isActuallyPaginated(12, 5), true);
  assert.equal(isActuallyPaginated(5, 5), false);   // 每页刚好等于总数：只有一页
  assert.equal(isActuallyPaginated(4, 10), false);  // 页容量大于总数
  assert.equal(isActuallyPaginated(0, 5), false);
  assert.equal(isActuallyPaginated(12, 0), false);
  assert.equal(isActuallyPaginated(12, -1), false);
});

test('localToGlobalIndex：g=(page-1)*pageSize+local', () => {
  assert.equal(localToGlobalIndex(1, 0, 5), 0);
  assert.equal(localToGlobalIndex(1, 4, 5), 4);
  assert.equal(localToGlobalIndex(2, 2, 5), 7);  // 题面跨页例子：第2页第3项 h
  assert.equal(localToGlobalIndex(3, 1, 5), 11);  // 短页 k,l 的最后一项
  assert.throws(() => localToGlobalIndex(1, 5, 5), /localIndex/);
  assert.throws(() => localToGlobalIndex(0, 0, 5), /page/);
});

test('globalToPage：与 localToGlobalIndex 互为反函数', () => {
  const ps = 5;
  for (let g = 0; g < 12; g += 1) {
    const { page, localIndex } = globalToPage(g, ps);
    assert.equal(localToGlobalIndex(page, localIndex, ps), g);
  }
  assert.deepEqual(globalToPage(7, 5), { page: 2, localIndex: 2 });
  assert.deepEqual(globalToPage(11, 5), { page: 3, localIndex: 1 });
});

test('paginate：切片、总页数、越界页码夹回', () => {
  const letters = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l'];
  const p2 = paginate(letters, 2, 5);
  assert.deepEqual(p2.items, ['f', 'g', 'h', 'i', 'j']);
  assert.equal(p2.totalPages, 3);
  assert.equal(p2.hasPrev, true);
  assert.equal(p2.hasNext, true);
  assert.equal(p2.paginated, true);
  const p3 = paginate(letters, 3, 5);
  assert.deepEqual(p3.items, ['k', 'l']);
  assert.equal(p3.hasNext, false);
  assert.deepEqual(paginate(letters, 99, 5).page, 3);
  assert.deepEqual(paginate(letters, 0, 5).page, 1);
  assert.equal(paginate(['a', 'b'], 1, 10).paginated, false);
});

test('resolveCrossPagePolicy：三种模式', () => {
  assert.deepEqual(
    resolveCrossPagePolicy({ total: 12, pageSize: 5 }),
    { mode: 'recompute', allowed: true, reason: null },
  );
  assert.equal(resolveCrossPagePolicy({ total: 12, pageSize: 5, crossPage: 'disable' }).mode, 'disabled');
  assert.equal(resolveCrossPagePolicy({ total: 4, pageSize: 10 }).mode, 'none');
});

const twelve = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l'];

test('跨页向下拖：a 从第1页到第2页 h 之前，全局修正后顺序正确', () => {
  const r = moveAcrossPages(twelve, { pageSize: 5, fromPage: 1, fromLocal: 0, toPage: 2, toLocal: 2 });
  assert.equal(r.ok, true);
  assert.equal(r.crossPage, true);
  assert.equal(r.policy, 'recompute');
  assert.equal(r.globalFrom, 0);
  assert.equal(r.globalAnchor, 7);   // h 的全局下标
  assert.equal(r.globalSlot, 7);      // 插到 h 之前 = 槽位 7
  assert.equal(r.insertAt, 6);        // 向下修正：7 - 1
  assert.deepEqual(r.items, ['b', 'c', 'd', 'e', 'f', 'g', 'a', 'h', 'i', 'j', 'k', 'l']);
  // 刷新后第 2 页切片：a 落在 g 与 h 之间，正是目标位置
  assert.deepEqual(paginate(r.items, 2, 5).items, ['g', 'a', 'h', 'i', 'j']);
});

test('跨页向上拖：j 从第2页末到第1页 b 之前', () => {
  const r = moveAcrossPages(twelve, { pageSize: 5, fromPage: 2, fromLocal: 4, toPage: 1, toLocal: 1 });
  assert.equal(r.direction, 'up');
  assert.equal(r.insertAt, 1);
  assert.deepEqual(r.items, ['a', 'j', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'k', 'l']);
  assert.deepEqual(paginate(r.items, 1, 5).items, ['a', 'j', 'b', 'c', 'd']);
});

test('跨页 after 落点等价于插到后一项之前', () => {
  // a 拖到第2页 f 之后（toLocal=0, placement=after → 槽位 6 = g 之前）
  const r = moveAcrossPages(twelve, {
    pageSize: 5, fromPage: 1, fromLocal: 0, toPage: 2, toLocal: 0, placement: 'after',
  });
  assert.deepEqual(r.items, ['b', 'c', 'd', 'e', 'f', 'a', 'g', 'h', 'i', 'j', 'k', 'l']);
  assert.deepEqual(paginate(r.items, 1, 5).items, ['b', 'c', 'd', 'e', 'f']);
  assert.deepEqual(paginate(r.items, 2, 5).items, ['a', 'g', 'h', 'i', 'j']);
});

test('跨页禁用策略：返回 cross_page_disabled 且顺序不变', () => {
  const r = moveAcrossPages(twelve, {
    pageSize: 5, fromPage: 1, fromLocal: 0, toPage: 2, toLocal: 2, crossPage: 'disable',
  });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'cross_page_disabled');
  assert.deepEqual(r.items, twelve);
});

test('跨页非法页码被拒', () => {
  assert.equal(moveAcrossPages(twelve, { pageSize: 5, fromPage: 1, fromLocal: 0, toPage: 9, toLocal: 2 }).reason,
    'page_index_out_of_range');
  assert.equal(moveAcrossPages(twelve, { pageSize: 5, fromPage: 1, fromLocal: 9, toPage: 2, toLocal: 2 }).reason,
    'bad_page_index');
});

test('跨页边界：拖到末页首项之前，全局结果与 id 锚点 oracle 一致', () => {
  // 12 项/每页 5：k 是第 3 页首项（全局 10）。a 拖到 k 之前：
  // 移除 a 后 k 左移到 9，修正插入下标 9，全局顺序为 bcdefghijakl。
  const viaPages = moveAcrossPages(twelve, {
    pageSize: 5, fromPage: 1, fromLocal: 0, toPage: 3, toLocal: 0,
  });
  const viaId = moveBeforeById(twelve, 'a', 'k');
  assert.equal(viaPages.ok, true);
  assert.deepEqual(viaPages.items, viaId.items);
  assert.deepEqual(viaPages.items, ['b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'a', 'k', 'l']);
  // 分页按新全局顺序重切：a 在第 2 页末位（全局 9），k/l 仍在第 3 页
  assert.deepEqual(paginate(viaPages.items, 2, 5).items, ['g', 'h', 'i', 'j', 'a']);
  assert.deepEqual(paginate(viaPages.items, 3, 5).items, ['k', 'l']);
});

test('createSortableList：跨页提交走全局顺序并推进版本', () => {
  const session = createSortableList({ items: twelve, pageSize: 5 });
  const before = session.store.get();
  const res = session.commitCrossPageDrag({
    fromPage: 1, fromLocal: 0, toPage: 2, toLocal: 2, baseVersion: before.version,
  });
  assert.equal(res.ok, true);
  assert.equal(res.version, 1);
  assert.deepEqual(res.order, ['b', 'c', 'd', 'e', 'f', 'g', 'a', 'h', 'i', 'j', 'k', 'l']);
  assert.deepEqual(session.view(2).items, ['g', 'a', 'h', 'i', 'j']);
  // 旧版本再提交 → 冲突
  const stale = session.commitCrossPageDrag({
    fromPage: 1, fromLocal: 1, toPage: 1, toLocal: 3, baseVersion: 0,
  });
  assert.equal(stale.conflict, true);
  assert.equal(stale.currentVersion, 1);
});

// ---------- 结论三：版本号并发控制 ----------

test('checkVersion：整数版本严格相等才接受', () => {
  assert.deepEqual(checkVersion(0, 0), { accepted: true, conflict: false });
  assert.deepEqual(checkVersion(0, 1), { accepted: false, conflict: true });
  assert.equal(checkVersion(undefined, 0).accepted, false);
});

test('版本化 store：匹配版本提交成功并 +1', () => {
  const store = createVersionedOrderStore(['a', 'b', 'c']);
  const r = store.commitOrder({ order: ['b', 'a', 'c'], baseVersion: 0 });
  assert.equal(r.ok, true);
  assert.equal(r.version, 1);
  assert.deepEqual(store.get().order, ['b', 'a', 'c']);
  assert.equal(store.get().version, 1);
});

test('版本化 store：旧版本提交被拒且状态不变（不静默覆盖）', () => {
  const store = createVersionedOrderStore(['a', 'b', 'c', 'd']);
  // 用户 A 先提交
  const a = store.commitOrder({ order: ['b', 'c', 'a', 'd'], baseVersion: 0 });
  assert.equal(a.version, 1);
  // 用户 B 拿着加载时的 v0 提交自己的顺序
  const b = store.commitOrder({ order: ['c', 'a', 'b', 'd'], baseVersion: 0 });
  assert.equal(b.ok, false);
  assert.equal(b.conflict, true);
  assert.equal(b.reason, 'version_mismatch');
  assert.equal(b.currentVersion, 1);
  assert.equal(b.signal, 'refresh');
  // 服务端仍是 A 的顺序与版本
  assert.deepEqual(store.get().order, ['b', 'c', 'a', 'd']);
  assert.equal(store.get().version, 1);
});

test('并发叙事：两人同时拖动，后提交者收到冲突→刷新→用新版本成功', () => {
  const store = createVersionedOrderStore(twelve);
  // A、B 几乎同时打开页面，都拿到 v0 与原始顺序
  const snapA = store.get();
  const snapB = store.get();
  assert.equal(snapA.version, 0);
  assert.equal(snapB.version, 0);

  // A 把 a 拖到 h 之前（跨页场景的全局结果）
  const planA = moveAcrossPages(twelve, { pageSize: 5, fromPage: 1, fromLocal: 0, toPage: 2, toLocal: 2 });
  const resA = store.commitOrder({ order: planA.items, baseVersion: snapA.version });
  assert.equal(resA.ok, true);
  assert.equal(resA.version, 1);
  assert.equal(commitResultSignal(resA).status, 'saved');

  // B 在自己的界面上把 j 拖到 b 之前，界面显示成功，但提交被版本挡住
  const planB = moveAcrossPages(twelve, { pageSize: 5, fromPage: 2, fromLocal: 4, toPage: 1, toLocal: 1 });
  const resB = store.commitOrder({ order: planB.items, baseVersion: snapB.version });
  assert.equal(resB.ok, false);
  const signalB = commitResultSignal(resB);
  assert.equal(signalB.status, 'conflict');
  assert.equal(signalB.shouldRefresh, true);
  // B 的覆盖没有发生：store 里是 A 的结果
  assert.deepEqual(store.get().order, planA.items);

  // B 刷新拿到 v1（A 的顺序），在最新顺序上重做自己的拖动再提交
  const refreshed = store.get();
  const rePlanB = moveAcrossPages(refreshed.order, { pageSize: 5, fromPage: 2, fromLocal: 4, toPage: 1, toLocal: 1 });
  const resB2 = store.commitOrder({ order: rePlanB.items, baseVersion: refreshed.version });
  assert.equal(resB2.ok, true);
  assert.equal(resB2.version, 2);
  // 最终顺序是在 A 的结果上应用 B 的移动，两人的意图都保留
  assert.notDeepEqual(resB2.order, planA.items);
});

test('版本化 store：commitMove 单笔路径同样有版本闸门且版本可续传', () => {
  const store = createVersionedOrderStore(['a', 'b', 'c', 'd']);
  const r1 = store.commitMove({ move: { movedId: 'a', beforeId: 'd' }, baseVersion: 0 });
  assert.equal(r1.ok, true);
  assert.equal(r1.version, 1);
  assert.deepEqual(r1.order, ['b', 'c', 'a', 'd']);
  // 用旧版本再提一笔 → 冲突
  const stale = store.commitMove({ move: { movedId: 'b', beforeId: null }, baseVersion: 0 });
  assert.equal(stale.conflict, true);
  // 用上一笔返回的新版本续提 → 成功（多笔序列的正确姿势）
  const r2 = store.commitMove({ move: { movedId: 'b', beforeId: null }, baseVersion: r1.version });
  assert.equal(r2.ok, true);
  assert.equal(r2.version, 2);
  assert.deepEqual(r2.order, ['c', 'a', 'd', 'b']);
});

test('版本化 store：整份顺序形状不符（长度/id 集合变化）被拒且不升版本', () => {
  const store = createVersionedOrderStore(['a', 'b', 'c']);
  const r = store.commitOrder({ order: ['a', 'b'], baseVersion: 0 });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'order_shape_mismatch');
  assert.equal(store.get().version, 0);
  const r2 = store.commitOrder({ order: ['a', 'b', 'x'], baseVersion: 0 });
  assert.equal(r2.reason, 'order_shape_mismatch');
});

test('版本化 store：订阅者只在成功写入时收到快照', () => {
  const store = createVersionedOrderStore(['a', 'b']);
  const seen = [];
  const off = store.subscribe((s) => seen.push(s.version));
  store.commitOrder({ order: ['b', 'a'], baseVersion: 0 });
  store.commitOrder({ order: ['a', 'b'], baseVersion: 0 }); // 冲突，不通知
  off();
  store.commitOrder({ order: ['a', 'b'], baseVersion: 1 }); // 已取消订阅
  assert.deepEqual(seen, [1]);
});

test('commitResultSignal：错误与冲突区分', () => {
  assert.equal(commitResultSignal({ ok: true }).status, 'saved');
  assert.equal(commitResultSignal({ ok: false, conflict: true, currentVersion: 3 }).shouldRefresh, true);
  const err = commitResultSignal({ ok: false, reason: 'bad_slot' });
  assert.equal(err.status, 'error');
  assert.equal(err.shouldRefresh, false);
});

// ---------- 结论四：载荷体积实测与策略选型 ----------

test('utf8ByteLength：按 UTF-8 字节计', () => {
  assert.equal(utf8ByteLength('a'), 1);
  assert.equal(utf8ByteLength('中文'), 6);
});

test('两种载荷构造器的形状与字节数', () => {
  const full = buildFullOrderPayload(['item_0001', 'item_0002', 'item_0003'], { version: 1 });
  assert.equal(full.kind, 'full-order');
  assert.deepEqual(full.payload, { type: 'full-order', version: 1, order: ['item_0001', 'item_0002', 'item_0003'] });
  assert.equal(full.bytes, utf8ByteLength(full.json));
  const move = buildMovePayload({ movedId: 'item_0001', beforeId: 'item_0003' }, { version: 1 });
  assert.equal(move.payload.type, 'move');
  assert.equal(move.payload.move.beforeId, 'item_0003');
  assert.equal(move.bytes, utf8ByteLength(move.json));
  // 极小列表上键名开销可能让单笔载荷并不更短；在题面规模（12 项）上单笔显著更小
  const full12 = buildFullOrderPayload(
    Array.from({ length: 12 }, (_, i) => `item_${String(i + 1).padStart(4, '0')}`), { version: 1 },
  );
  assert.ok(move.bytes < full12.bytes);
  const append = buildMovePayload({ movedId: 'x', beforeId: null });
  assert.equal(append.payload.move.beforeId, null);
});

test('compareSubmitStrategies：实算体积，单笔载荷在规模曲线上恒定 O(1)', () => {
  const cmp = compareSubmitStrategies({ size: 12, moveCount: 3 });
  const byKind = Object.fromEntries(cmp.strategies.map((s) => [s.kind, s]));
  assert.ok(byKind['pairwise-move'].perRequestBytes < byKind['full-order'].perRequestBytes);
  assert.equal(byKind['pairwise-move'].totalBytes, byKind['pairwise-move'].perRequestBytes * 3);
  // 曲线：整份顺序字节随 N 线性增长，单笔移动字节不随 N 变
  const c12 = cmp.curve.find((c) => c.size === 12);
  const c1000 = cmp.curve.find((c) => c.size === 1000);
  assert.ok(c1000.fullOrderBytes > c12.fullOrderBytes * 4);
  assert.equal(c1000.moveBytes, c12.moveBytes);
  assert.ok(c1000.fullOrderBytes > 10000); // N=1000 时整份约 12KB
});

test('conflictProfile：整份原子无中间态；多笔单笔有中间态负担', () => {
  assert.equal(conflictProfile('full-order', { moveCount: 3 }).atomicWrite, true);
  assert.equal(conflictProfile('full-order', { moveCount: 3 }).score, 1);
  const pw = conflictProfile('pairwise-move', { moveCount: 3 });
  assert.equal(pw.intermediateStates, true);
  assert.equal(pw.sequenceRequired, true);
  assert.equal(pw.atomicWrite, false);
  assert.ok(pw.score < 0.5);
  const pwSingle = conflictProfile('pairwise-move', { moveCount: 1 });
  assert.equal(pwSingle.intermediateStates, false);
  assert.equal(pwSingle.atomicWrite, true);
  assert.equal(pwSingle.score, 1); // 单笔移动同样是一次原子版本提交
  assert.ok(pwSingle.score > pw.score);
});

test('rankSubmitStrategies：默认权重下规范 workload 选中 full-order，排名确定', () => {
  const cmp = compareSubmitStrategies({ size: 12, moveCount: 3 });
  const rank = rankSubmitStrategies(cmp);
  assert.equal(rank[0].kind, 'full-order');
  assert.ok(rank[0].score > rank[1].score);
  // 纯体积权重下 pairwise 反超
  const rankByVolume = rankSubmitStrategies(cmp, { volumeWeight: 1, conflictWeight: 0 });
  assert.equal(rankByVolume[0].kind, 'pairwise-move');
  // 两次排序结果稳定（无随机/无遍历序依赖）
  assert.deepEqual(rankSubmitStrategies(cmp).map((r) => r.kind), rank.map((r) => r.kind));
});

test('chooseSubmitStrategy：规范 workload 默认选 full-order；预算闸超限改选 pairwise', () => {
  const canonical = compareSubmitStrategies({ size: 12, moveCount: 3 });
  const chosen = chooseSubmitStrategy(canonical);
  assert.equal(chosen.chosen, 'full-order'); // 冲突安全权重优先，且 12 项整份仅 187B/请求

  // 超大规模 + 单笔拖动时，体积维度本身就让 pairwise 排名靠前
  const bigSingle = compareSubmitStrategies({ size: 1000, moveCount: 1 });
  assert.equal(rankSubmitStrategies(bigSingle)[0].kind, 'pairwise-move');

  // 预算闸：即使默认排名倾向 full，单请求超过预算也强制走 pairwise
  const budgeted = chooseSubmitStrategy(bigSingle, { maxFullBytes: 1024 });
  assert.equal(budgeted.chosen, 'pairwise-move');
  assert.equal(budgeted.budgeted, true);
});

test('compareSubmitTiming：请求数精确可算', () => {
  const t = compareSubmitTiming({ gestures: 1, eventsPerGesture: 12 });
  assert.equal(t['on-release'].requests, 1);
  assert.equal(t['every-event'].requests, 12);
  const many = compareSubmitTiming({ gestures: 4, eventsPerGesture: 8 });
  assert.equal(many['on-release'].requests, 4);
  assert.equal(many['every-event'].requests, 32);
});

// ---------- 结论四配套：两种提交路径都能端到端跑通版本协议 ----------

test('端到端：full-order 与 pairwise 两条提交路径共用同一版本闸门', () => {
  const store1 = createVersionedOrderStore(twelve);
  const plan = moveAcrossPages(twelve, { pageSize: 5, fromPage: 1, fromLocal: 0, toPage: 2, toLocal: 2 });
  const p = buildFullOrderPayload(plan.items, { version: 0 });
  const r1 = store1.commitOrder({ order: p.payload.order, baseVersion: 0 });
  assert.equal(r1.ok, true);
  assert.deepEqual(r1.order, plan.items);

  const store2 = createVersionedOrderStore(twelve);
  const desc = describeTargetMove(twelve, 0, 7); // a → h 之前（全局锚点7）
  const mp = buildMovePayload(desc, { version: 0 });
  const r2 = store2.commitMove({ move: mp.payload.move, baseVersion: 0 });
  assert.equal(r2.ok, true);
  assert.deepEqual(r2.order, plan.items); // id 描述与索引修正得到同一全局顺序
});

// ---------- 结论五：同一串拖动重放两次得到同样最终顺序 ----------

test('replayDragSequence：题面单步复现修正后的当前页顺序', () => {
  const r = replayDragSequence(['a', 'b', 'c', 'd'], [{ from: 0, to: 3 }]);
  assert.equal(r.ok, true);
  assert.deepEqual(r.items, ['b', 'c', 'a', 'd']);
});

test('replayDragSequence：同一串拖动重放两次结果与轨迹完全一致', () => {
  const initial = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  const sequence = [
    { from: 0, to: 3 },
    { from: 2, to: 6 },
    { from: 5, to: 1 },
    { from: 7, to: 4 },
    { from: 1, to: 1 }, // 含一步原地
  ];
  const run1 = replayDragSequence(initial, sequence);
  const run2 = replayDragSequence(initial, sequence);
  assert.equal(run1.ok, true);
  assert.deepEqual(run2.items, run1.items);
  assert.deepEqual(run2.trace, run1.trace);
  // 初始数组不被修改
  assert.deepEqual(initial, ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
  // 结果是同一批元素的排列
  assert.deepEqual([...run1.items].sort(), [...initial].sort());
});

// 确定性伪随机（仅测试用）：固定种子，保证每次跑测试序列相同
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('replayDragSequence：300 组种子随机序列，两次重放恒等且不丢元素', () => {
  const rng = mulberry32(20261206);
  const n = 8;
  const initial = Array.from({ length: n }, (_, i) => String.fromCharCode(97 + i));
  for (let s = 0; s < 300; s += 1) {
    const len = 1 + Math.floor(rng() * 8);
    const moves = Array.from({ length: len }, () => ({
      from: Math.floor(rng() * n),
      to: Math.floor(rng() * n),
      ...(rng() < 0.5 ? { placement: rng() < 0.5 ? 'before' : 'after' } : {}),
    }));
    const r1 = replayDragSequence(initial, moves);
    const r2 = replayDragSequence(initial, moves);
    assert.equal(r1.ok, true, `seed sequence ${s} failed: ${r1.reason}`);
    assert.deepEqual(r2.items, r1.items, `sequence ${s} replay diverged`);
    assert.deepEqual([...r1.items].sort(), initial.sort(), `sequence ${s} lost/duplicated items`);
  }
});

test('replayMoveLog：id 日志两次重放一致，且与逐笔应用相同', () => {
  const initial = [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }];
  const ops = [
    { movedId: 1, beforeId: 4 },
    { movedId: 5, beforeId: 2 },
    { movedId: 3, beforeId: null },
  ];
  const r1 = replayMoveLog(initial, ops);
  const r2 = replayMoveLog(initial, ops);
  assert.deepEqual(r2.items, r1.items);
  let live = initial.map((x) => ({ ...x }));
  for (const op of ops) live = moveBeforeById(live, op.movedId, op.beforeId).items;
  assert.deepEqual(r1.items, live);
});

test('重放与并发组合：同一串跨页拖动在两个 store 上重放得到同一终态', () => {
  const sequence = [
    { from: 0, to: 7 }, // a -> h 之前（全局坐标）
    { from: 9, to: 1 }, // j -> b 之前
  ];
  const expected = replayDragSequence(twelve, sequence).items;
  const storeA = createVersionedOrderStore(twelve);
  const storeB = createVersionedOrderStore(twelve);
  for (const store of [storeA, storeB]) {
    let base = 0;
    for (const m of sequence) {
      const cur = store.get();
      const r = applyTargetMove(cur.order, m.from, m.to);
      const committed = store.commitOrder({ order: r.items, baseVersion: base });
      assert.equal(committed.ok, true);
      base = committed.version;
    }
    assert.deepEqual(store.get().order, expected);
  }
});
