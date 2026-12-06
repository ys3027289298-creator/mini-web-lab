// seal 模块自检（一）：模板关键区、推荐位算法、相交警告、路线对照、印章图片合成
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TEMPLATES,
  FIXED_ANCHOR,
  SEAL_METRICS,
  getTemplate,
  keyRegionList,
  forbiddenUnion,
  rectsIntersect,
  intersectionArea,
  rectGap,
  unionRects,
  recommendPosition,
  checkSealWarning,
  handleDragDrop,
  mulberry32,
  simulateStrategy,
  compareSealStrategies,
  STRATEGY_IDS,
  whiteToTransparent,
  flattenOverBackground,
  extractSpotPlate,
  prepareSealForPrint,
  sliceSealImage,
} from '../src/seal.mjs';

const SEAL = { width: 100, height: 100 };
const HABIT = { x: 460, y: 660, width: 100, height: 100 };

// ---------- 模板与关键区域 ----------

test('三种模板都定义了金额/签章栏/日期三类关键区域', () => {
  const ids = Object.keys(TEMPLATES);
  assert.deepEqual(ids.sort(), ['bottom_right_amount', 'middle_table', 'top_table']);
  for (const t of Object.values(TEMPLATES)) {
    const kinds = keyRegionList(t).map((r) => r.kind).sort();
    assert.deepEqual(kinds, ['amount', 'date', 'signature'], `${t.id} 三类区域齐全`);
  }
});

test('三种模板的关键区坐标互不相同（模板要各自维护）', () => {
  const sigs = Object.values(TEMPLATES).map((t) =>
    keyRegionList(t).map((r) => `${r.kind}:${r.x},${r.y},${r.width}x${r.height}`).join('|'));
  assert.equal(new Set(sigs).size, 3);
});

test('事故复现：习惯拖到右下角，在模板二压住金额', () => {
  const t2 = TEMPLATES.bottom_right_amount;
  const r = checkSealWarning(HABIT, t2);
  assert.equal(r.warning, true);
  assert.ok(r.hits.some((h) => h.kind === 'amount'), '命中金额区');
  const amount = t2.regions.amount;
  assert.ok(intersectionArea(HABIT, amount) > 0);
});

test('同一个右下角习惯位在模板一/三也会压到日期（关键区位置随模板变化）', () => {
  assert.ok(checkSealWarning(HABIT, TEMPLATES.top_table).hits.some((h) => h.kind === 'date'));
  assert.ok(checkSealWarning(HABIT, TEMPLATES.middle_table).hits.some((h) => h.kind === 'date'));
});

test('getTemplate 接受 id、对象与自定义布局', () => {
  assert.equal(getTemplate('top_table').id, 'top_table');
  const custom = getTemplate({ page: { width: 400, height: 600 }, regions: { amount: { x: 1, y: 2, width: 10, height: 10 } } });
  assert.equal(custom.id, 'custom');
  assert.equal(keyRegionList(custom).length, 1);
});

test('unionRects 合并相交矩形', () => {
  const u = unionRects([
    { x: 0, y: 0, width: 10, height: 10 },
    { x: 5, y: 5, width: 10, height: 10 },
    { x: 100, y: 100, width: 20, height: 20 },
  ]);
  assert.equal(u.length, 2);
  assert.ok(u.some((r) => r.x === 0 && r.y === 0 && r.width === 15 && r.height === 15));
});

// ---------- 推荐位算法 ----------

test('推荐位对三种模板都成立：在页内、尺寸正确、与任一关键区零相交', () => {
  for (const t of Object.values(TEMPLATES)) {
    const r = recommendPosition(t, SEAL);
    assert.equal(r.ok, true, `${t.id} 有可行推荐位`);
    const p = r.position;
    assert.equal(p.width, 100);
    assert.equal(p.height, 100);
    assert.ok(p.x >= 24 && p.y >= 24);
    assert.ok(p.x + p.width <= t.page.width - 24 + 1e-9);
    assert.ok(p.y + p.height <= t.page.height - 24 + 1e-9);
    for (const region of keyRegionList(t)) {
      assert.equal(rectsIntersect(p, region), false, `${t.id} 推荐位不压 ${region.kind}`);
    }
    // 并集（合并后）层面同样不相交：推荐位落在三者并集之外
    for (const merged of forbiddenUnion(t)) {
      assert.equal(rectsIntersect(p, merged), false, `${t.id} 推荐位在关键区并集之外`);
    }
  }
});

test('推荐位贴近签章栏（章应落在签章栏附近而不是随便找个角落）', () => {
  for (const t of Object.values(TEMPLATES)) {
    const r = recommendPosition(t, SEAL);
    const sig = t.regions.signature;
    assert.ok(rectGap(r.position, sig) <= 20, `${t.id} 推荐位距签章栏足够近`);
  }
});

test('三个模板给出的推荐位坐标随各自关键区不同而不同', () => {
  const positions = Object.values(TEMPLATES).map((t) => {
    const r = recommendPosition(t, SEAL);
    return `${r.position.x},${r.position.y}`;
  });
  assert.ok(new Set(positions).size >= 2);
});

test('同一模板同一输入推荐两次结果完全一致（确定性）', () => {
  for (const t of Object.values(TEMPLATES)) {
    const a = recommendPosition(t, SEAL);
    const b = recommendPosition(t, SEAL);
    assert.deepEqual(a, b);
  }
});

test('章比可盖框大时返回 seal_too_large', () => {
  const r = recommendPosition(TEMPLATES.top_table, { width: 580, height: 760 });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'seal_too_large');
});

test('关键区把可盖区占满时返回 no_feasible_position（不硬给位）', () => {
  const layout = {
    page: { width: 100, height: 100 },
    regions: {
      amount: { x: 0, y: 0, width: 100, height: 40 },
      signature: { x: 0, y: 40, width: 100, height: 30 },
      date: { x: 0, y: 70, width: 100, height: 30 },
    },
  };
  const r = recommendPosition(layout, { width: 20, height: 20 }, { margin: 0, clearance: 0, step: 2 });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no_feasible_position');
});

// ---------- 相交警告与拖放编排 ----------

test('警告触发条件：印章矩形与任一关键区相交即 warning，且列出命中区域', () => {
  const r = checkSealWarning({ x: 380, y: 660, width: 100, height: 100 }, TEMPLATES.bottom_right_amount);
  assert.equal(r.warning, true);
  assert.equal(r.trigger, 'seal_rect_intersects_any_key_region');
  assert.ok(r.hits.length >= 1);
  assert.ok(r.hits.every((h) => h.overlapArea > 0));
});

test('完全在空白可盖区不告警', () => {
  const r = checkSealWarning({ x: 60, y: 180, width: 100, height: 100 }, TEMPLATES.bottom_right_amount);
  assert.equal(r.warning, false);
  assert.equal(r.hits.length, 0);
});

test('边贴边（零面积相交）按「相交」定义不算触发', () => {
  // 模板二签章栏 y=[660,760]；章底边正好压在 y=660 边界上
  const r = checkSealWarning({ x: 60, y: 560, width: 100, height: 100 }, TEMPLATES.bottom_right_amount);
  const sigHit = r.hits.find((h) => h.kind === 'signature');
  assert.equal(sigHit, undefined);
});

test('handleDragDrop：压金额时返回警告并附带安全推荐位；推荐位本身不压关键区', () => {
  const r = handleDragDrop(HABIT, TEMPLATES.bottom_right_amount);
  assert.equal(r.ok, true);
  assert.equal(r.warning, true);
  assert.ok(r.hits.some((h) => h.kind === 'amount'));
  assert.ok(r.recommendation);
  for (const region of keyRegionList(TEMPLATES.bottom_right_amount)) {
    assert.equal(rectsIntersect(r.recommendation, region), false);
  }
});

test('handleDragDrop：拖出页面的章被夹回，夹回后仍能给出告警/推荐', () => {
  const r = handleDragDrop({ x: 590, y: 790, width: 100, height: 100 }, TEMPLATES.top_table);
  assert.equal(r.ok, true);
  assert.ok(r.position.x + 100 <= 600);
  assert.ok(r.position.y + 100 <= 800);
});

test('警告不阻止放置：用户坚持拖在关键区也允许（只提示）', () => {
  const r = handleDragDrop(HABIT, TEMPLATES.bottom_right_amount);
  assert.equal(r.position.x, HABIT.x);
  assert.equal(r.position.y, HABIT.y);
  assert.equal(r.warning, true);
});

// ---------- 路线对照：灵活度与出错率 ----------

test('确定性随机流可重放', () => {
  const a = mulberry32(42);
  const b = mulberry32(42);
  assert.deepEqual([a(), a(), a()], [b(), b(), b()]);
  assert.notEqual(mulberry32(1)(), mulberry32(2)());
});

test('模拟结果确定：同策略同参数两次一致', () => {
  const a = simulateStrategy(STRATEGY_IDS.TEMPLATE_RECOMMEND, { samplesPerTemplate: 24 });
  const b = simulateStrategy(STRATEGY_IDS.TEMPLATE_RECOMMEND, { samplesPerTemplate: 24 });
  assert.deepEqual(a, b);
});

test('三条路线的灵活度定义符合产品决策：推荐/只警告可拖=1，强制固定=0', () => {
  assert.equal(simulateStrategy(STRATEGY_IDS.TEMPLATE_RECOMMEND).flexibility, 1);
  assert.equal(simulateStrategy(STRATEGY_IDS.WARNING_ONLY).flexibility, 1);
  assert.equal(simulateStrategy(STRATEGY_IDS.FIXED_POSITION).flexibility, 0);
  assert.equal(simulateStrategy(STRATEGY_IDS.FIXED_POSITION).adjustable, false);
});

test('强制固定右下角在三种模板上都压关键区（单一坐标无法适配三种布局）', () => {
  const r = simulateStrategy(STRATEGY_IDS.FIXED_POSITION);
  assert.equal(r.errorRate, 1);
  assert.deepEqual(r.perTemplate.map((p) => p.errorRate), [1, 1, 1]);
  assert.deepEqual(FIXED_ANCHOR, HABIT);
});

test('按模板推荐路线出错率在两成预算内，且比只警告/固定位显著低', () => {
  const cmp = compareSealStrategies();
  const rec = cmp.pair.recommend;
  const warn = cmp.warningOnlyCounterexample;
  const fixed = cmp.pair.fixed;
  assert.ok(rec.errorRate <= SEAL_METRICS.tolerance + 1e-9, `推荐路线出错率 ${rec.errorRate} 应 ≤ 0.2`);
  assert.ok(rec.errorRate < warn.errorRate);
  assert.ok(rec.errorRate < fixed.errorRate);
  // 叙事结论：加推荐位后退回（碰撞）率降了大半
  assert.ok(cmp.returnRateReductionVsWarning >= 0.5, `降幅 ${cmp.returnRateReductionVsWarning}`);
  assert.equal(cmp.winner, STRATEGY_IDS.TEMPLATE_RECOMMEND);
  assert.equal(cmp.recommendationDominatesFixed, true);
  assert.equal(cmp.ranked[0].strategy, STRATEGY_IDS.TEMPLATE_RECOMMEND);
});

test('权重极端化时排序仍确定，且推荐路线在默认权重下分数最高', () => {
  const cmp = compareSealStrategies({ weights: { flexibility: 0.5, error: 0.5 } });
  assert.equal(cmp.ranked[0].strategy, STRATEGY_IDS.TEMPLATE_RECOMMEND);
  for (const row of cmp.ranked) assert.equal(typeof row.score, 'number');
});

// ---------- 印章图片：透明通道 / 白框 ----------

function makeSealImage() {
  // 2x2：白、深红印、深红印、白（模拟带白底/透明被 flatten 成白的 PNG）
  const data = new Uint8ClampedArray(2 * 2 * 4);
  const px = (i, [r, g, b, a]) => {
    data[i * 4] = r; data[i * 4 + 1] = g; data[i * 4 + 2] = b; data[i * 4 + 3] = a;
  };
  px(0, [255, 255, 255, 255]);
  px(1, [192, 57, 43, 255]);
  px(2, [192, 57, 43, 255]);
  px(3, [255, 255, 255, 255]);
  return { width: 2, height: 2, data };
}

test('whiteToTransparent：白色变透明、深色印章保留且不改输入', () => {
  const img = makeSealImage();
  const original = new Uint8ClampedArray(img.data);
  const out = whiteToTransparent(img);
  assert.equal(out.data[3], 0); // 白像素 alpha=0
  assert.equal(out.data[15], 0); // 另一白像素
  assert.deepEqual([out.data[4], out.data[5], out.data[6], out.data[7]], [192, 57, 43, 255]);
  assert.deepEqual([out.data[8], out.data[9], out.data[10], out.data[11]], [192, 57, 43, 255]);
  assert.deepEqual(img.data, original); // 输入未被修改
});

test('按深色背景合成后白框消失：原白区落为背景色，印章红色保留', () => {
  const keyed = whiteToTransparent(makeSealImage());
  const flat = flattenOverBackground(keyed, { r: 20, g: 20, b: 30 });
  assert.equal(flat.data[3], 255); // 输出不透明
  assert.deepEqual([flat.data[0], flat.data[1], flat.data[2]], [20, 20, 30]); // 白区=深背景
  assert.deepEqual([flat.data[12], flat.data[13], flat.data[14]], [20, 20, 30]);
  assert.ok(flat.data[4] > 150 && flat.data[6] < 100); // 印章仍是红的
  // 整张图没有近白像素（白框没了）
  let maxLuma = 0;
  for (let i = 0; i < flat.data.length; i += 4) {
    maxLuma = Math.max(maxLuma, 0.299 * flat.data[i] + 0.587 * flat.data[i + 1] + 0.114 * flat.data[i + 2]);
  }
  assert.ok(maxLuma < 200);
});

test('直接合成带 alpha 的印章图：透明区同样落为背景而非白色', () => {
  const img = makeSealImage();
  img.data[3] = 0; // 白像素其实是透明的
  img.data[15] = 0;
  const flat = flattenOverBackground(img, { r: 10, g: 10, b: 10 });
  assert.deepEqual([flat.data[0], flat.data[1], flat.data[2]], [10, 10, 10]);
  assert.deepEqual([flat.data[12], flat.data[13], flat.data[14]], [10, 10, 10]);
});

test('extractSpotPlate 产出专色版：白区覆盖 0、印区覆盖满，带专色名', () => {
  const plate = extractSpotPlate(makeSealImage());
  assert.equal(plate.mode, 'spot-color');
  assert.equal(plate.spot.name, 'SEAL_RED');
  assert.equal(plate.coverage.length, 4);
  assert.equal(plate.coverage[0], 0);
  assert.equal(plate.coverage[3], 0);
  assert.equal(plate.coverage[1], 255);
  assert.equal(plate.coverage[2], 255);
});

test('prepareSealForPrint 按策略分派 spot/composite/keyout/auto', () => {
  const img = makeSealImage();
  assert.equal(prepareSealForPrint(img, { strategy: 'spot' }).mode, 'spot-color');
  assert.equal(prepareSealForPrint(img, { strategy: 'keyout' }).mode, 'keyed');
  const comp = prepareSealForPrint(img, { strategy: 'composite', background: { r: 0, g: 0, b: 0 } });
  assert.equal(comp.mode, 'composited');
  assert.equal(prepareSealForPrint(img).mode, 'keyed');
  assert.equal(prepareSealForPrint(img, { background: { r: 1, g: 2, b: 3 } }).mode, 'composited');
  assert.throws(() => prepareSealForPrint(img, { strategy: 'composite' }), /background/);
});

test('sliceSealImage 竖直切两片且像素不串', () => {
  const img = { width: 4, height: 1, data: new Uint8ClampedArray(16) };
  const setPx = (x, c) => {
    const i = x * 4;
    img.data[i] = c[0]; img.data[i + 1] = c[1]; img.data[i + 2] = c[2]; img.data[i + 3] = 255;
  };
  setPx(0, [255, 255, 255]);
  setPx(1, [192, 57, 43]);
  setPx(2, [30, 60, 200]);
  setPx(3, [255, 255, 255]);
  const slices = sliceSealImage(img, { cuts: 2 });
  assert.equal(slices.length, 2);
  assert.deepEqual([slices[0].width, slices[0].height, slices[0].sourceX], [2, 1, 0]);
  assert.deepEqual([slices[1].width, slices[1].height, slices[1].sourceX], [2, 1, 2]);
  assert.deepEqual([slices[0].data[4], slices[0].data[5], slices[0].data[6]], [192, 57, 43]);
  assert.deepEqual([slices[1].data[0], slices[1].data[1], slices[1].data[2]], [30, 60, 200]);
});
