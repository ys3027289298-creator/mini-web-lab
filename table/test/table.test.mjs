
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  sortRows, toggleAll, pageState, layout, groupBy,
  resolveColumnWidths, checkColumnInvariant, fixedBudget,
  Z_LAYER, layerFor, checkStacking,
  DEFAULT_ROW_HEIGHT, HEADER_HORIZONTAL_VIRTUALIZATION, rowWindow,
  fixedLeftOffsets, syncedScroll,
  IMPL_OPTIONS, rankImplementations, robustWinner,
} from '../src/table.mjs';

const rows = [{ v: 3 }, { v: 1 }, { v: 2 }];
test('升序', () => {
  assert.deepEqual(sortRows(rows, 'v').map((r) => r.v), [1, 2, 3]);
});
test('降序', () => {
  assert.deepEqual(sortRows(rows, 'v', 'desc').map((r) => r.v), [3, 2, 1]);
});
test('空值排最后', () => {
  const r = sortRows([{ v: null }, { v: 1 }], 'v');
  assert.equal(r[1].v, null);
});
test('不修改原数组', () => {
  const a = [...rows];
  sortRows(a, 'v');
  assert.equal(a[0].v, 3);
});
test('全选当前页', () => {
  const s = toggleAll(new Set(), [1, 2], true);
  assert.deepEqual([...s].sort(), [1, 2]);
});
test('取消当前页', () => {
  const s = toggleAll(new Set([1, 2, 3]), [1, 2], false);
  assert.deepEqual([...s], [3]);
});
test('全选状态', () => {
  assert.equal(pageState(new Set([1, 2]), [1, 2]), 'all');
});
test('半选状态', () => {
  assert.equal(pageState(new Set([1]), [1, 2]), 'partial');
});
test('未选状态', () => {
  assert.equal(pageState(new Set(), [1, 2]), 'none');
});
test('固定列宽度', () => {
  const r = layout(1000, [{ width: 100, fixed: 'left' }, { width: 50, fixed: 'right' }, { width: 200 }]);
  assert.deepEqual(r, { left: 100, right: 50, rest: 850 });
});
test('宽度不足时剩余为 0', () => {
  assert.equal(layout(100, [{ width: 200, fixed: 'left' }]).rest, 0);
});
test('分组保持顺序', () => {
  const g = groupBy([{ k: 'a' }, { k: 'b' }, { k: 'a' }], 'k');
  assert.equal(g[0].rows.length, 2);
});

// ===== 横向对齐：同一份列定义驱动表头和表体 =====
const columns = [
  { key: 'id', width: 80, fixed: 'left' },
  { key: 'name', minWidth: 120 },
  { key: 'note', flex: 2 },
];

test('列宽只解析一次，表头与表体总宽相等（病因根因）', () => {
  const plan = resolveColumnWidths(columns, 1000, { gutter: 15 });
  // 两容器消费同一份结果，而不是各自按内容重算
  const header = checkColumnInvariant(plan.widths, plan.widths);
  assert.equal(header.ok, true);
  assert.equal(header.delta, 0);
  assert.equal(plan.widths[0].width, 80);
  assert.equal(plan.totalWidth, 1000 - 15);
});

test('自适应列按 flex 权重分配剩余宽度', () => {
  const plan = resolveColumnWidths(columns, 680); // 600 剩余，flex 1:2
  const [, name, note] = plan.widths;
  assert.equal(name.width, 200);
  assert.equal(note.width, 400);
});

test('minWidth 兜底可撑爆视口，交给横向滚动而不是压缩', () => {
  const plan = resolveColumnWidths([{ key: 'a', minWidth: 300 }, { key: 'b', minWidth: 300 }], 400);
  assert.equal(plan.totalWidth, 600);
});

test('总宽不一致时报警而不是默默偏着', () => {
  const plan = resolveColumnWidths(columns, 1000);
  const drifted = plan.widths.map((w) => ({ ...w, width: w.width + 2 })); // 模拟各自按内容算
  const warns = [];
  const r = checkColumnInvariant(plan.widths, drifted, { onWarn: (m) => warns.push(m) });
  assert.equal(r.ok, false);
  assert.ok(r.delta > 0);
  assert.equal(warns.length, 1);
});

test('子像素取整在容差内不报警', () => {
  const plan = resolveColumnWidths(columns, 1000);
  const rounded = plan.widths.map((w, i) => ({ ...w, width: w.width + (i === 0 ? 0.4 : 0) }));
  assert.equal(checkColumnInvariant(plan.widths, rounded, { onWarn() {} }).ok, true);
});

test('固定列预算：占比超 30% 判为过量', () => {
  const plan = resolveColumnWidths([{ key: 'id', width: 400, fixed: 'left' }, { key: 'x' }], 1000);
  assert.equal(fixedBudget(plan, 1000).ok, false);
  assert.equal(fixedBudget(plan, 2000).ok, true);
});

test('gutter 预留：表体竖滚动条不再吃掉对齐宽度', () => {
  const plan = resolveColumnWidths(columns, 1000, { gutter: 17 });
  assert.equal(plan.totalWidth + plan.gutter, 1000);
});

// ===== 层级栈 =====
test('五级层级严格递增', () => {
  assert.equal(checkStacking().ok, true);
});

test('固定列表体压住普通表体，但压不住表头', () => {
  assert.ok(layerFor({ fixed: true }) > layerFor({}));
  assert.ok(layerFor({ header: true }) > layerFor({ fixed: true }));
});

test('固定列表头高于普通表头，筛选浮层最高且不被固定列挡', () => {
  assert.ok(layerFor({ header: true, fixed: true }) > layerFor({ header: true }));
  assert.equal(layerFor({ popup: true }), Z_LAYER.HEADER_POPUP);
  assert.ok(layerFor({ popup: true }) > layerFor({ header: true, fixed: true }));
});

test('层级数值整体缩放 20% 后序关系不变（结论误差不超过两成）', () => {
  const scaled = Object.fromEntries(Object.entries(Z_LAYER).map(([k, v]) => [k, v * 1.2]));
  assert.equal(checkStacking(scaled).ok, true);
  const shrunk = Object.fromEntries(Object.entries(Z_LAYER).map(([k, v]) => [k, v * 0.8]));
  assert.equal(checkStacking(shrunk).ok, true);
});

// ===== 固定行高虚拟化 =====
test('窗口只覆盖可见行加 overscan，千行不再全量渲染', () => {
  const w = rowWindow({ scrollTop: 1000, viewportHeight: 400, totalRows: 2000 });
  assert.equal(w.start, 25 - 4);
  assert.equal(w.end, 35 + 4);
  assert.ok(w.end - w.start < 50);
});

test('撑高 = 行高 × 总行数，上下内边距之和等于撑高减去窗口高度', () => {
  const w = rowWindow({ scrollTop: 0, viewportHeight: 400, totalRows: 2000 });
  assert.equal(w.spacerHeight, 2000 * DEFAULT_ROW_HEIGHT);
  const windowH = (w.end - w.start) * DEFAULT_ROW_HEIGHT;
  assert.equal(w.paddingTop + windowH + w.paddingBottom, w.spacerHeight);
});

test('空数据返回空窗口且不产生负内边距', () => {
  const w = rowWindow({ scrollTop: 0, viewportHeight: 400, totalRows: 0 });
  assert.deepEqual(w, { start: 0, end: 0, paddingTop: 0, paddingBottom: 0, spacerHeight: 0 });
});

test('滚到底不越界', () => {
  const w = rowWindow({ scrollTop: 1e6, viewportHeight: 400, totalRows: 100 });
  assert.equal(w.end, 100);
});

test('行高为常量，不接受测量/非法行高', () => {
  assert.throws(() => rowWindow({ scrollTop: 0, viewportHeight: 10, totalRows: 10, rowHeight: 0 }));
});

test('表头不做横向虚拟化（反例：回收列会闪）', () => {
  assert.equal(HEADER_HORIZONTAL_VIRTUALIZATION, false);
});

test('固定列左偏移由列定义累计，与 scrollLeft 无关', () => {
  const plan = resolveColumnWidths(
    [{ key: 'a', width: 100, fixed: 'left' }, { key: 'b', width: 60, fixed: 'left' }, { key: 'c' }],
    800,
  );
  assert.deepEqual(fixedLeftOffsets(plan), [{ key: 'a', left: 0 }, { key: 'b', left: 100 }]);
});

// ===== 滚动确定性：重放一致 =====
test('同一次滚动重放两次给出同样的对齐结果', () => {
  const event = { scrollLeft: 372, scrollTop: 815 };
  assert.deepEqual(syncedScroll(event), syncedScroll(event));
});

test('表头只同步横向，纵向滚动只属于表体', () => {
  const s = syncedScroll({ scrollLeft: 100, scrollTop: 500 });
  assert.deepEqual(s.header, { scrollLeft: 100, scrollTop: 0 });
  assert.deepEqual(s.body, { scrollLeft: 100, scrollTop: 500 });
});

// ===== 选型：定制自由度与实现成本各算一次 =====
test('三种路线都在自由度和成本两个维度上有显式打分', () => {
  for (const o of IMPL_OPTIONS) {
    assert.ok(o.freedom >= 1 && o.freedom <= 5);
    assert.ok(o.cost >= 1 && o.cost <= 5);
  }
});

test('按两项加权排序，DOM 路线排第一', () => {
  const ranked = rankImplementations();
  assert.equal(ranked[0].id, 'dom');
  for (let i = 1; i < ranked.length; i++) assert.ok(ranked[i - 1].score >= ranked[i].score);
});

test('权重 ±20% 扰动下最优选择不变（三个结论误差不超过两成）', () => {
  const r = robustWinner();
  assert.equal(r.stable, true);
  assert.equal(r.winner, 'dom');
});
