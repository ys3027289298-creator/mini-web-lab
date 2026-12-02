
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chooseFormat, pickSize, placeholder, shouldLoad, estimateBytes,
  tierCountForRange, sizeTiers, pickResponsive, lazyMargin, negotiateFormat,
  qualityFor, selectImage, aspectBox, buildPreloadLink, rankStrategies,
  TIER_COUNT, LAZY_MARGIN_DEFAULT, QUALITY_BY_CONTENT,
} from '../src/image.mjs';

test('支持 avif 且是照片', () => {
  assert.equal(chooseFormat({ supportsAvif: true, supportsWebp: true, isPhoto: true }), 'avif');
});
test('支持 avif 但是图标', () => {
  assert.equal(chooseFormat({ supportsAvif: true, supportsWebp: true, isPhoto: false }), 'webp');
});
test('只支持 webp', () => {
  assert.equal(chooseFormat({ supportsAvif: false, supportsWebp: true, isPhoto: true }), 'webp');
});
test('都不支持退回 jpeg', () => {
  assert.equal(chooseFormat({ supportsAvif: false, supportsWebp: false, isPhoto: true }), 'jpeg');
});

// ---- 结论一：尺寸档位 ----
test('档数公式：1440/360、可辨比 2 得到 3 档', () => {
  assert.equal(tierCountForRange(1440, 360, 2), 3);
  assert.equal(tierCountForRange(1440, 360, 2), TIER_COUNT);
});
test('档位是几何级数 [360,720,1440]', () => {
  assert.deepEqual(sizeTiers(), [360, 720, 1440]);
});
test('非法区间返回 -1 / 空档', () => {
  assert.equal(tierCountForRange(100, 200), -1);
  assert.deepEqual(sizeTiers({ min: 0 }), []);
});
test('向上取整到最近一档避免模糊：375 CSS ×2=750 取 1440', () => {
  const tiers = sizeTiers();
  assert.equal(pickResponsive(375, 2, tiers), 1440);
});
test('375 CSS ×1=375 取 720 而非 360（向上取整）', () => {
  assert.equal(pickResponsive(375, 1, sizeTiers()), 720);
});
test('桌面 1200 CSS ×1=1200 取 1440', () => {
  assert.equal(pickResponsive(1200, 1, sizeTiers()), 1440);
});
test('超过最大档取最大档', () => {
  assert.equal(pickResponsive(2000, 3, sizeTiers()), 1440);
});
test('dpr 封顶 3', () => {
  assert.equal(pickResponsive(375, 4, sizeTiers()), pickResponsive(375, 3, sizeTiers()));
});
test('非法入参返回 null', () => {
  assert.equal(pickResponsive(100, 2, []), null);
  assert.equal(pickResponsive(0, 2, sizeTiers()), null);
});
test('既有 pickSize 行为不变', () => {
  assert.equal(pickSize(100, 2, [100, 200, 400]), 200);
  assert.equal(pickSize(100, 3, [100, 200, 400]), 200);
  assert.equal(pickSize(500, 2, [100, 200, 400]), 400);
  assert.equal(pickSize(100, 1, []), null);
});

// ---- 结论二：懒加载阈值 ----
test('阈值 = RTT × 滚动速度：100ms × 1500px/s = 150px', () => {
  assert.equal(lazyMargin(), 150);
  assert.equal(LAZY_MARGIN_DEFAULT, 150);
});
test('3G 慢网 RTT=300ms 阈值提高并夹在 600 上限', () => {
  assert.equal(lazyMargin({ rttMs: 300, scrollSpeed: 2000 }), 600);
});
test('极快网也不低于 100px 下限，防白屏', () => {
  assert.equal(lazyMargin({ rttMs: 20, scrollSpeed: 1000 }), 100);
});
test('非法输入返回 -1', () => {
  assert.equal(lazyMargin({ rttMs: -1 }), -1);
});
test('shouldLoad 用新默认阈值，且非法距离不加载', () => {
  assert.equal(shouldLoad(150), true);
  assert.equal(shouldLoad(151), false);
  assert.equal(shouldLoad(NaN), false);
  assert.equal(shouldLoad(Infinity), false);
});
test('自定义 margin 仍生效（旧调用方兼容）', () => {
  assert.equal(shouldLoad(100, { margin: 300 }), true);
  assert.equal(shouldLoad(500, { margin: 300 }), false);
});

// ---- 结论三：格式协商 ----
test('Accept 带 avif 协商到 avif', () => {
  assert.equal(negotiateFormat('image/avif,image/webp,*/*;q=0.8'), 'avif');
});
test('无 avif 有 webp 协商到 webp', () => {
  assert.equal(negotiateFormat('image/webp,image/apng,*/*;q=0.8'), 'webp');
});
test('老设备只收 jpeg', () => {
  assert.equal(negotiateFormat('image/jpeg,*/*;q=0.8'), 'jpeg');
  assert.equal(negotiateFormat(''), 'jpeg');
});
test('q=0 的类型不算支持', () => {
  assert.equal(negotiateFormat('image/avif;q=0,image/webp'), 'webp');
});
test('质量按内容类型分：照片低、图表高', () => {
  assert.ok(qualityFor('photo', 'webp') < qualityFor('graphic', 'webp'));
  assert.ok(qualityFor('photo', 'avif') < qualityFor('graphic', 'avif'));
  assert.equal(qualityFor('photo', 'gif'), -1);
});
test('未知内容类型按图表（保守保画质）', () => {
  assert.equal(qualityFor('unknown', 'webp'), QUALITY_BY_CONTENT.graphic.webp);
});

// ---- 一次选片 + 可重放 ----
test('selectImage 给出档位/格式/质量三元组', () => {
  assert.deepEqual(
    selectImage({ displayWidth: 375, dpr: 2, acceptHeader: 'image/avif', contentType: 'photo' }),
    { width: 1440, format: 'avif', quality: 48 },
  );
  assert.deepEqual(
    selectImage({ displayWidth: 375, dpr: 2, acceptHeader: '', contentType: 'graphic' }),
    { width: 1440, format: 'jpeg', quality: 88 },
  );
});
test('同批图片重放两次选择结果完全一致', () => {
  const requests = [
    { displayWidth: 360, dpr: 2, acceptHeader: 'image/avif,image/webp', contentType: 'photo' },
    { displayWidth: 768, dpr: 1, acceptHeader: 'image/webp', contentType: 'graphic' },
    { displayWidth: 1200, dpr: 2, acceptHeader: '', contentType: 'photo' },
    { displayWidth: 375, dpr: 3, acceptHeader: 'image/avif', contentType: 'graphic' },
  ];
  const run = () => requests.map((r) => JSON.stringify(selectImage(r)));
  assert.deepEqual(run(), run());
});

// ---- 占位防 CLS ----
test('宽高比从原始尺寸算出', () => {
  const box = aspectBox(1920, 1080);
  assert.equal(box.ratio, 1920 / 1080);
  assert.equal(box.style, 'aspect-ratio:16/9');
});
test('非整数比例约简：1440x720 -> 2/1', () => {
  assert.equal(aspectBox(1440, 720).style, 'aspect-ratio:2/1');
});
test('非法尺寸返回 null', () => {
  assert.equal(aspectBox(0, 100), null);
});
test('既有 placeholder 行为不变', () => {
  assert.equal(placeholder({ width: 200, height: 100 }).ratio, 0.5);
  assert.ok(placeholder({ width: 100, height: 100 }).style.includes('aspect-ratio'));
});

// ---- 首屏预加载 ----
test('preload 带 high 优先级且不出现 lazy', () => {
  const link = buildPreloadLink({ href: '/hero.avif', type: 'image/avif', imagesrcset: '/hero.avif 1440w' });
  assert.match(link, /rel="preload"/);
  assert.match(link, /fetchpriority="high"/);
  assert.doesNotMatch(link, /loading="lazy"/);
});

// ---- 策略排序：确定性 + ±20% 扰动结论不翻转 ----
// 数值取自 image/pipeline 对 1440w 首屏照片的实测（avif 17400 / webp 41742 / jpeg 85717 字节）
function sampleMetrics() {
  return [
    { name: 'webp-only', heroBytes: 41742, buildMs: 1097 },
    { name: 'multi-format', heroBytes: 17400, buildMs: 3648 },
  ];
}
test('先按首屏传输量排序，多格式胜出', () => {
  assert.deepEqual(rankStrategies(sampleMetrics()).map((m) => m.name), ['multi-format', 'webp-only']);
});
test('传输量抖动 ±20% 排序不翻转（结论误差不超过两成）', () => {
  for (const sign of [-1, 1]) {
    const jittered = sampleMetrics().map((m) => ({
      ...m,
      heroBytes: Math.round(m.heroBytes * (1 + sign * 0.2)),
    }));
    assert.deepEqual(rankStrategies(jittered).map((m) => m.name), ['multi-format', 'webp-only']);
  }
});
test('传输量相同再按构建耗时，平局按名称', () => {
  const tied = [
    { name: 'b', heroBytes: 100, buildMs: 300 },
    { name: 'a', heroBytes: 100, buildMs: 300 },
    { name: 'c', heroBytes: 100, buildMs: 100 },
  ];
  assert.deepEqual(rankStrategies(tied).map((m) => m.name), ['c', 'a', 'b']);
});

test('avif 最省', () => {
  assert.ok(estimateBytes(1000, 'avif') < estimateBytes(1000, 'webp'));
});
test('未知格式返回 -1', () => {
  assert.equal(estimateBytes(1000, 'gif'), -1);
});
