
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  overlapStats,
  lisIndices,
  movesBound,
  calibrateThreshold,
  decideMode,
  planReorder,
  executePlan,
  DEFAULT_OVERLAP_THRESHOLD,
} from '../src/reorder.mjs';

// ---- 假 DOM 列表适配器：用数组模拟 insertBefore/appendChild/remove ----
class ArrayHost {
  constructor(ids = []) {
    this.children = ids.map((id) => ({ id }));
    this.nodes = new Map(this.children.map((n) => [n.id, n]));
    this.existingPlaceCalls = 0; // 对已存在节点的 place 次数 == 真实 DOM 移动次数
    this.created = [];
    this.removed = [];
  }
  remove(id) {
    const i = this.children.findIndex((n) => n.id === id);
    if (i >= 0) {
      this.children.splice(i, 1);
      this.nodes.delete(id);
      this.removed.push(id);
    }
  }
  place(id, anchorBeforeId) {
    let node = this.nodes.get(id);
    if (!node) {
      node = { id };
      this.nodes.set(id, node);
      this.created.push(id);
    } else {
      this.existingPlaceCalls++;
    }
    const cur = this.children.indexOf(node);
    if (cur !== -1) this.children.splice(cur, 1);
    if (anchorBeforeId == null) {
      this.children.push(node);
      return;
    }
    const ref = this.nodes.get(anchorBeforeId);
    const at = this.children.indexOf(ref);
    if (at === -1) this.children.push(node);
    else this.children.splice(at, 0, node);
  }
  order() {
    return this.children.map((n) => n.id);
  }
}

// 确定性伪随机
function mulberry32(seed) {
  return function () {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function shuffled(arr, rand) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

test('重合率：完全相同的一批数据为 1', () => {
  const s = overlapStats(['a', 'b', 'c'], ['c', 'a', 'b']);
  assert.equal(s.sharedCount, 3);
  assert.equal(s.overlapRate, 1);
  assert.equal(s.jaccard, 1);
});

test('重合率：全新数据为 0', () => {
  const s = overlapStats(['a', 'b', 'c'], ['x', 'y', 'z']);
  assert.equal(s.overlapRate, 0);
  assert.equal(s.jaccard, 0);
  assert.deepEqual(s.oldOnly, ['a', 'b', 'c']);
  assert.deepEqual(s.newOnly, ['x', 'y', 'z']);
});

test('重合率：长度变化时分母取较长列表', () => {
  // 旧 10 项，新 10 项中 6 项共同 -> 0.6；Jaccard = 6/14
  const old10 = Array.from({ length: 10 }, (_, i) => `o${i}`);
  const new10 = [...old10.slice(0, 6), ...Array.from({ length: 4 }, (_, i) => `n${i}`)];
  const s1 = overlapStats(old10, new10);
  assert.equal(s1.overlapRate, 0.6);
  assert.ok(Math.abs(s1.jaccard - 6 / 14) < 1e-9);

  // 筛选收缩：旧 10 项，新只留 5 项共同 -> 5/10 = 0.5
  const s2 = overlapStats(old10, old10.slice(0, 5));
  assert.equal(s2.overlapRate, 0.5);
  assert.equal(s2.jaccard, 0.5);
});

test('LIS：前移一项时只有该项是序列外移动', () => {
  // 旧下标序列 [1,2,3,4,0]（a 从首位移到末位）
  assert.deepEqual(lisIndices([1, 2, 3, 4, 0]), [0, 1, 2, 3]);
  assert.equal(movesBound(5, 4), 1);
});

test('LIS：完全逆序时长度为 1，需要 n-1 次移动', () => {
  const idx = lisIndices([3, 2, 1, 0]);
  assert.deepEqual(idx, [3]); // 平局选最后一个，稳定可复现
  assert.equal(movesBound(4, idx.length), 3);
});

test('LIS：混合序列给出正确锚点下标（patience 选最小尾值的那条 LIS）', () => {
  // 两条等长 LIS：[0,1,2,5]（下标 0,2,3,4）与 [0,1,2,4]（下标 0,2,3,5）；
  // tails 替换 + prev 重建稳定返回后者（终点尾值更小）。
  assert.deepEqual(lisIndices([0, 3, 1, 2, 5, 4]), [0, 2, 3, 5]);
});

test('LIS：空序列与有序序列', () => {
  assert.deepEqual(lisIndices([]), []);
  assert.deepEqual(lisIndices([0, 1, 2]), [0, 1, 2]);
});

test('LIS 性质：随机排列上结果合法且长度等于暴力 DP 的 LIS', () => {
  const rand = mulberry32(20261202);
  for (let trial = 0; trial < 300; trial++) {
    const n = Math.floor(rand() * 14);
    const seq = shuffled(Array.from({ length: n }, (_, i) => i), rand);
    const idx = lisIndices(seq);
    // 返回下标严格递增
    for (let i = 1; i < idx.length; i++) assert.ok(idx[i] > idx[i - 1]);
    // 对应值严格递增
    for (let i = 1; i < idx.length; i++) assert.ok(seq[idx[i]] > seq[idx[i - 1]]);
    // 暴力 O(n^2) LIS 长度
    const dp = new Array(n).fill(1);
    for (let i = 0; i < n; i++)
      for (let j = 0; j < i; j++) if (seq[j] < seq[i]) dp[i] = Math.max(dp[i], dp[j] + 1);
    assert.equal(idx.length, n ? Math.max(...dp) : 0);
  }
});

test('默认阈值是 0.6', () => {
  assert.equal(DEFAULT_OVERLAP_THRESHOLD, 0.6);
});

test('策略：同批重排（r=1）走 move', () => {
  const p = planReorder(['a', 'b', 'c', 'd', 'e'], ['b', 'c', 'd', 'e', 'a']);
  assert.equal(p.mode, 'move');
  assert.equal(p.reason, 'same-batch-reorder');
  assert.equal(p.moveCount, 1);
  assert.deepEqual(p.keepIds, ['b', 'c', 'd', 'e']);
  assert.deepEqual(p.moves.map((m) => m.id), ['a']);
  assert.equal(p.moves[0].anchorBefore, null); // 移到末尾，无右侧锚点
});

test('策略：全新筛选数据（r=0）走 rebuild', () => {
  const p = planReorder(['a', 'b', 'c'], ['x', 'y', 'z']);
  assert.equal(p.mode, 'rebuild');
  assert.equal(p.reason, 'overlap-below-threshold');
  assert.equal(p.moveCount, 0);
  assert.equal(executePlan(p, new ArrayHost(['a', 'b', 'c'])).applied, false);
});

test('策略：重合率 0.5 低于 0.6 阈值走 rebuild', () => {
  const old10 = Array.from({ length: 10 }, (_, i) => `o${i}`);
  const new10 = [...old10.slice(0, 5), ...Array.from({ length: 5 }, (_, i) => `n${i}`)];
  const p = planReorder(old10, new10);
  assert.equal(p.overlap.overlapRate, 0.5);
  assert.equal(p.mode, 'rebuild');
  assert.equal(p.reason, 'overlap-below-threshold');
});

test('策略：重合率恰为 0.6 过门；自定义更严阈值则 rebuild', () => {
  const old10 = Array.from({ length: 10 }, (_, i) => `o${i}`);
  const new10 = [...old10.slice(0, 6), ...Array.from({ length: 4 }, (_, i) => `n${i}`)];
  assert.equal(planReorder(old10, new10).mode, 'move');
  const strict = planReorder(old10, new10, { threshold: 0.8 });
  assert.equal(strict.mode, 'rebuild');
  assert.equal(strict.reason, 'overlap-below-threshold');
});

test('成本闸：移动数超过 重建代价/单次移动代价 时回退 rebuild', () => {
  const oldRev = Array.from({ length: 10 }, (_, i) => `o${i}`);
  const newRev = [...oldRev].reverse(); // LIS=1 -> m=9
  const expensiveMove = planReorder(oldRev, newRev, { rebuildCost: 20, moveCost: 4 });
  assert.equal(expensiveMove.costs.moveBudget, 5);
  assert.equal(expensiveMove.moveCount, 9);
  assert.equal(expensiveMove.mode, 'rebuild');
  assert.equal(expensiveMove.reason, 'move-budget-exceeded');

  const cheapMove = planReorder(oldRev, newRev, { rebuildCost: 100, moveCost: 4 });
  assert.equal(cheapMove.mode, 'move');

  // 边界相等：m=3, budget=3 -> 仍走 move
  const d = decideMode(overlapStats(['a', 'b', 'c', 'd'], ['d', 'c', 'b', 'a']), 3, {
    threshold: 0.6,
    rebuildCost: 6,
    moveCost: 2,
  });
  assert.equal(d.mode, 'move');
  assert.equal(d.moveBudget, 3);
});

test('成本参数非法抛错', () => {
  assert.throws(() => decideMode(overlapStats(['a'], ['a']), 0, { moveCost: 0 }), /moveCost/);
  assert.throws(() => calibrateThreshold({ rebuildCost: 10, moveCost: 0, length: 10 }), /moveCost/);
});

test('阈值标定：行越重门槛越低，且落在经验区间', () => {
  const light = calibrateThreshold({ rebuildCost: 2, moveCost: 1, length: 2 }); // alpha=1
  const mid = calibrateThreshold({ rebuildCost: 40, moveCost: 1, length: 10 }); // alpha=4
  const heavy = calibrateThreshold({ rebuildCost: 100, moveCost: 1, length: 10 }); // alpha=10
  assert.ok(light >= mid && mid > heavy);
  assert.equal(light, 0.85);
  assert.equal(mid, 0.75);
  assert.ok(heavy > 0.55 && heavy < 0.65); // alpha≈10 对应推荐点 0.6
  for (let alpha = 1; alpha <= 1000; alpha *= 1.5) {
    const tau = calibrateThreshold({ rebuildCost: alpha * 10, moveCost: 1, length: 10 });
    assert.ok(tau >= 0.4 && tau <= 0.85);
  }
});

test('执行计划：交换两项恰好移动 1 个已有节点且顺序正确', () => {
  const plan = planReorder(['a', 'b'], ['b', 'a']);
  const host = new ArrayHost(['a', 'b']);
  const result = executePlan(plan, host);
  assert.equal(result.applied, true);
  assert.deepEqual(host.order(), ['b', 'a']);
  assert.equal(host.existingPlaceCalls, 1);
});

test('执行计划：首项跨到末尾只 append 一次，LIS 锚点零触碰', () => {
  const plan = planReorder(['a', 'b', 'c', 'd', 'e'], ['b', 'c', 'd', 'e', 'a']);
  const host = new ArrayHost(['a', 'b', 'c', 'd', 'e']);
  executePlan(plan, host);
  assert.deepEqual(host.order(), ['b', 'c', 'd', 'e', 'a']);
  assert.equal(host.existingPlaceCalls, 1);
  assert.deepEqual(host.created, []);
  assert.deepEqual(host.removed, []);
});

test('执行计划：逆序 n 项恰好 n-1 次移动', () => {
  const ids = ['a', 'b', 'c', 'd'];
  const plan = planReorder(ids, [...ids].reverse());
  const host = new ArrayHost(ids);
  executePlan(plan, host);
  assert.deepEqual(host.order(), ['d', 'c', 'b', 'a']);
  assert.equal(host.existingPlaceCalls, 3);
});

test('执行计划：新增/删除与移动混合时顺序精确', () => {
  const plan = planReorder(['a', 'b', 'c', 'd'], ['a', 'x', 'b', 'y', 'c']);
  assert.deepEqual(plan.removes.map((r) => r.id), ['d']);
  assert.deepEqual(plan.creates.map((c) => c.id), ['x', 'y']);
  assert.equal(plan.moveCount, 0);
  const host = new ArrayHost(['a', 'b', 'c', 'd']);
  executePlan(plan, host);
  assert.deepEqual(host.order(), ['a', 'x', 'b', 'y', 'c']);
  assert.deepEqual(host.created, ['x', 'y']);
  assert.deepEqual(host.removed, ['d']);
  assert.equal(host.existingPlaceCalls, 0);
});

test('随机属性：任意新旧序列上执行计划都得到目标顺序且移动次数 == m', () => {
  const rand = mulberry32(99887766);
  for (let trial = 0; trial < 500; trial++) {
    const nOld = Math.floor(rand() * 12);
    const oldIds = Array.from({ length: nOld }, (_, i) => `old${i}`);
    const k = Math.floor(rand() * (nOld + 1)); // 共同 id 数
    const shared = shuffled(oldIds.slice(0, k), rand);
    const freshCount = Math.floor(rand() * 6);
    const fresh = Array.from({ length: freshCount }, (_, j) => `new${trial}_${j}`);
    const newIds = shuffled([...shared, ...fresh], rand);

    // threshold=0 强制走 move 路径，专门验证执行器/锚点算法
    const plan = planReorder(oldIds, newIds, { threshold: 0 });
    assert.equal(plan.mode, 'move');
    assert.equal(plan.moveCount, plan.moves.length);
    assert.equal(plan.moveCount, plan.overlap.sharedCount - plan.lis.length);

    const host = new ArrayHost(oldIds);
    executePlan(plan, host);
    assert.deepEqual(host.order(), newIds);
    assert.equal(host.existingPlaceCalls, plan.moveCount);
    // LIS 锚点节点绝不能被 place
    for (const id of plan.keepIds) {
      const calls = plan.placements.filter((p) => p.id === id).length;
      assert.equal(calls, 0);
    }
    // 每个 move 的锚点都是最终顺序里右侧最近的 keep
    for (const mv of plan.moves) {
      const idx = newIds.indexOf(mv.id);
      const rightKeep = newIds.slice(idx + 1).find((id) => plan.keepIds.includes(id));
      assert.equal(mv.anchorBefore, rightKeep ?? null);
    }
  }
});

test('真实场景串起来：拖拽一项后的计划数据可直接驱动 DOM 适配器', () => {
  // 模拟 20 项列表把第 3 项拖到第 17 项之后
  const ids = Array.from({ length: 20 }, (_, i) => `row-${i}`);
  const dragged = ids[2];
  const newIds = ids.filter((id) => id !== dragged);
  const insertAt = 17; // 插到新数组下标 17
  newIds.splice(insertAt, 0, dragged);

  const plan = planReorder(ids, newIds);
  assert.equal(plan.mode, 'move');
  assert.equal(plan.moveCount, 1); // LIS 长度 19
  assert.equal(plan.lis.length, 19);
  assert.equal(plan.moves[0].id, dragged);

  const host = new ArrayHost(ids);
  executePlan(plan, host);
  assert.deepEqual(host.order(), newIds);
  assert.equal(host.existingPlaceCalls, 1); // 只有被拖项发生 DOM 移动
});
