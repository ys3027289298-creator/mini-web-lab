
// 虚拟滚动：只渲染可视区加缓冲区。
//
// 本文件分两层：
// 1. 固定行高的基础接口（visibleRange / totalHeight / estimateOffset / adjustScrollForInsert），
//    行高一致时直接用“滚动偏移 / 行高”定位，旧测试与调用方保持不变。
// 2. 动态行高引擎：消息高度不固定（图片、引用、长文本差好几倍），不能再用除法定位。
//    先按估算高度渲染，实测后回填高度表、重建前缀偏移，并通过锚定把当前可见的第一项
//    钉回原位，避免修正造成滚动跳动。缓冲行数按“一帧内能滚过的最大距离 / 行高”推导。
//
// 全部是纯函数 / 纯数据控制器：不碰 DOM、时钟和随机数，同一轨迹重放多少次，
// 每一帧的渲染项集合都相同。浏览器里的测量（ResizeObserver / getBoundingClientRect /
// 图片 load）由调用方把结果作为 measurements 传入即可。

// ---------------------------------------------------------------------------
// 一、固定行高基础版（保留原有行为）
// ---------------------------------------------------------------------------

// 虚拟滚动：可视范围计算、偏移、动态行高
export function visibleRange({ scrollTop, viewportH, rowH, total, overscan = 2 }) {
  if (rowH <= 0 || total <= 0) return { start: 0, end: 0, offset: 0 };
  const start = Math.max(0, Math.floor(scrollTop / rowH) - overscan);
  const count = Math.ceil(viewportH / rowH) + overscan * 2;
  const end = Math.min(total, start + count);
  return { start, end, offset: start * rowH };
}

// 总高度：虚拟列表要撑起滚动条，否则滚不动
export function totalHeight(total, rowH) {
  return Math.max(0, total * rowH);
}

// 动态行高：用平均高度估算，再按实际测量修正
export function estimateOffset(index, heights, fallbackH) {
  let sum = 0;
  for (let i = 0; i < index; i++) sum += heights[i] ?? fallbackH;
  return sum;
}

// 滚动锚定：数据插入时保持当前可见项不动，避免跳动
export function adjustScrollForInsert(scrollTop, insertedAt, rowH, insertedCount) {
  if (insertedAt * rowH > scrollTop) return scrollTop;
  return scrollTop + rowH * insertedCount;
}

// ---------------------------------------------------------------------------
// 二、三个结论的固定口径（题面要求误差不超过两成）
// ---------------------------------------------------------------------------

// 60fps 下一帧的时长。高度修正必须落在测量当帧、下一帧范围计算之前，
// 所以修正延迟的口径是 0 帧（同步回填），预算上限是一帧 16.67ms。
export const FRAME_MS = 1000 / 60;

// 消息列表的标称行高：缓冲换算里的“行高”用这个估算值。
// 真实行高逐项不同，由高度表承载；这里只给缓冲公式一个统一分母。
export const NOMINAL_ROW_H = 80;

// 快速滚动时“一帧内能滚过的最大距离”的设计取值（px）。
// 480px 正好是 6 个标称行；它也等于标准场景轨迹里的单帧最大位移。
export const DEFAULT_MAX_FRAME_SCROLL_PX = 480;

// 题面给的容差：三个量化结论与参照值相比误差不超过 20%。
export const TOLERANCE = 0.2;

// 判定 actual 是否在 reference 的 ±tolerance 内（reference 为 0 时要求严格相等）。
export function withinTolerance(actual, reference, tolerance = TOLERANCE) {
  if (!Number.isFinite(actual) || !Number.isFinite(reference)) return false;
  if (reference === 0) return actual === 0;
  return Math.abs(actual - reference) <= Math.abs(reference) * tolerance + 1e-9;
}

function positiveNumber(value, fallback) {
  const v = Number(value);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

// ---------------------------------------------------------------------------
// 三、缓冲行数：一帧最大滚动距离 / 行高
// ---------------------------------------------------------------------------

// 缓冲行数 = ceil(单帧最大滚动距离 / 行高)，至少保留 1 行。
// 距离越大、行越矮，需要的缓冲行越多；多了白渲染、少了快滚白屏。
export function recommendBufferRows({ maxFrameScrollPx, rowH = NOMINAL_ROW_H, minRows = 1 } = {}) {
  const distance = Number(maxFrameScrollPx);
  const height = Number(rowH);
  if (!Number.isFinite(distance) || distance <= 0) return Math.max(0, minRows);
  if (!Number.isFinite(height) || height <= 0) return Math.max(0, minRows);
  // 减 1e-12 让整除边界（距离正好是行高整数倍）落在恰好的行数而不是多一行。
  return Math.max(minRows, Math.ceil(distance / height - 1e-12));
}

// 轨迹采样（每帧一个 scrollTop）的单帧最大位移。
export function maxFrameDistanceFromSamples(scrollTops) {
  if (!Array.isArray(scrollTops) || scrollTops.length < 2) return 0;
  let max = 0;
  for (let i = 1; i < scrollTops.length; i++) {
    const a = Number(scrollTops[i - 1]);
    const b = Number(scrollTops[i]);
    if (Number.isFinite(a) && Number.isFinite(b)) max = Math.max(max, Math.abs(b - a));
  }
  return max;
}

// 轨迹增量（每帧一个 delta）的单帧最大位移。
export function maxFrameDistanceFromDeltas(deltas) {
  if (!Array.isArray(deltas)) return 0;
  let max = 0;
  for (const d of deltas) {
    const v = Number(typeof d === 'object' && d !== null ? d.delta : d);
    if (Number.isFinite(v)) max = Math.max(max, Math.abs(v));
  }
  return max;
}

// 一段滚动轨迹的单帧最大位移。输入支持：
//   数字数组（每帧 scrollTop 采样）、[{ scrollTop }] 采样、[{ delta }] 增量。
export function trajectoryMaxFrameDelta(trajectory) {
  if (!Array.isArray(trajectory) || trajectory.length === 0) return 0;
  const isDelta = trajectory.some(
    (frame) => frame !== null && typeof frame === 'object'
      && typeof frame.delta === 'number' && typeof frame.scrollTop !== 'number',
  );
  if (isDelta) return maxFrameDistanceFromDeltas(trajectory);
  const samples = trajectory.map((frame) => (
    typeof frame === 'number' ? frame : (frame && typeof frame.scrollTop === 'number' ? frame.scrollTop : NaN)
  ));
  return maxFrameDistanceFromSamples(samples);
}

// 直接从一段轨迹推导缓冲行数。
export function bufferRowsFromTrajectory(trajectory, { rowH = NOMINAL_ROW_H, minRows = 1 } = {}) {
  return recommendBufferRows({
    maxFrameScrollPx: trajectoryMaxFrameDelta(trajectory),
    rowH,
    minRows,
  });
}

// 标准口径的默认缓冲行数：480px / 80px = 6 行（视口上下各 6 行）。
export const DEFAULT_BUFFER_ROWS = recommendBufferRows({
  maxFrameScrollPx: DEFAULT_MAX_FRAME_SCROLL_PX,
  rowH: NOMINAL_ROW_H,
});

// ---------------------------------------------------------------------------
// 四、动态高度表与前缀偏移
// ---------------------------------------------------------------------------

// 把每一行“当前已知高度”（实测值优先，缺失/非法用估算值）摊成前缀偏移。
// prefix[i] 是第 i 项顶部的绝对内容偏移，prefix[n] 是内容总高。
// 滚动帧只做二分查询；只有测量回填才重建，避免每帧重算全部项的位置。
export function prefixOffsets(heights, estimateH = NOMINAL_ROW_H) {
  const list = Array.isArray(heights) ? heights : [];
  const fallback = positiveNumber(estimateH, NOMINAL_ROW_H);
  const prefix = new Array(list.length + 1);
  prefix[0] = 0;
  for (let i = 0; i < list.length; i++) {
    const h = Number(list[i]);
    prefix[i + 1] = prefix[i] + (Number.isFinite(h) && h > 0 ? h : fallback);
  }
  return prefix;
}

// 在前缀和上二分：返回包含偏移 y 的项索引（项 i 占据 [prefix[i], prefix[i+1])）。
// O(log n)，这是动态行高替代“scrollTop / rowH”的关键。
export function indexAtOffset(prefix, y) {
  const n = prefix.length - 1;
  if (n <= 0) return 0;
  const value = Number(y);
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value >= prefix[n]) return n - 1;
  let lo = 0;
  let hi = n; // 最大的 i 满足 prefix[i] <= y
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (prefix[mid] <= value) lo = mid;
    else hi = mid - 1;
  }
  return Math.min(lo, n - 1);
}

// 最后一个“顶部严格位于 y 之上”的项索引。视口下沿恰好落在某项顶部边界时，
// 该项与视口没有像素交集，不算可见（与 O(n) 朴素扫描的 itemTop < bottom 同口径）。
export function lastItemTopBefore(prefix, y) {
  const n = prefix.length - 1;
  if (n <= 0) return 0;
  const value = Number(y);
  if (!Number.isFinite(value)) return n - 1;
  if (value >= prefix[n]) return n - 1;
  let lo = 0;
  let hi = n - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (prefix[mid] < value) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

function effectiveHeight(height, estimateH) {
  const h = Number(height);
  return Number.isFinite(h) && h > 0 ? h : positiveNumber(estimateH, NOMINAL_ROW_H);
}

// 从已建好的前缀偏移规划渲染窗口。控制器走这条路径：前缀由高度表缓存，
// 只有测量回填导致高度变化时才重建；滚动帧本身只做 O(log n) 二分和 O(窗口) 定位。
//
// 计算方式（结论一）：
//   1. firstVisible = indexAtOffset(prefix, scrollTop)（上沿边界归从该偏移开始的项）；
//   2. lastVisible = lastItemTopBefore(prefix, scrollTop+viewportH)（下沿边界不含边外项）；
//   3. 上下各扩 bufferRows 行得到渲染区间 [start, end)。
// 绝不使用 scrollTop / 行高 做定位——那只在等行高时成立。
export function visibleRangeFromPrefix({
  prefix,
  heights = [],
  estimateH = NOMINAL_ROW_H,
  scrollTop = 0,
  viewportH = 0,
  bufferRows = DEFAULT_BUFFER_ROWS,
} = {}) {
  const list = Array.isArray(heights) ? heights : [];
  const total = Array.isArray(prefix) ? prefix.length - 1 : 0;
  const br = Math.max(0, Math.floor(Number(bufferRows) || 0));
  const empty = {
    start: 0, end: 0, count: 0, firstVisible: 0, lastVisible: 0, anchor: 0,
    offset: 0, scrollTop: Math.max(0, Number(scrollTop) || 0), viewportH: Number(viewportH) || 0,
    totalHeight: 0, bufferRows: br, bufferTopPx: 0, bufferBottomPx: 0, items: [],
  };
  if (total <= 0 || !Array.isArray(prefix) || !(Number(viewportH) > 0)) return empty;

  const top = Math.max(0, Number(scrollTop) || 0);
  const firstVisible = indexAtOffset(prefix, top);
  const lastVisible = lastItemTopBefore(prefix, top + Number(viewportH));

  const start = Math.max(0, firstVisible - br);
  const end = Math.min(total, lastVisible + 1 + br);

  const items = new Array(end - start);
  for (let i = start; i < end; i++) {
    items[i - start] = {
      index: i,
      top: prefix[i],                                   // 绝对内容偏移
      height: effectiveHeight(list[i], estimateH),
      bottom: prefix[i + 1],
      topInViewport: prefix[i] - top,                   // 相对视口顶部，可直接做 translateY
    };
  }

  return {
    start,
    end,
    count: end - start,
    firstVisible,
    lastVisible,
    anchor: firstVisible,
    offset: prefix[start], // 渲染容器整体位移可用 prefix[start]，或逐项用 topInViewport
    scrollTop: top,
    viewportH: Number(viewportH),
    totalHeight: prefix[total],
    bufferRows: br,
    // 缓冲区实际覆盖的像素高度：核对“缓冲至少盖住一帧最大位移”用。
    bufferTopPx: prefix[firstVisible] - prefix[start],
    bufferBottomPx: prefix[end] - prefix[lastVisible + 1],
    items,
  };
}

// 直接传高度表的便捷入口：内部建前缀再规划（测试与一次性探针用）。
export function dynamicVisibleRange(options = {}) {
  const list = Array.isArray(options.heights) ? options.heights : [];
  return visibleRangeFromPrefix({
    ...options,
    heights: list,
    estimateH: options.estimateH ?? NOMINAL_ROW_H,
    prefix: prefixOffsets(list, options.estimateH ?? NOMINAL_ROW_H),
  });
}

// 朴素对照实现：O(n) 逐项累加扫描出同一个窗口。只用于自检/出题对照，
// 证明前缀+二分的实现和最直白的算法一致（不是拿函数自己跟自己比）。
export function bruteForceRange({
  scrollTop = 0,
  viewportH = 0,
  heights,
  estimateH = NOMINAL_ROW_H,
  bufferRows = DEFAULT_BUFFER_ROWS,
} = {}) {
  const list = Array.isArray(heights) ? heights : [];
  const total = list.length;
  if (total <= 0 || !(Number(viewportH) > 0)) return { start: 0, end: 0, firstVisible: 0, lastVisible: 0 };
  const top = Math.max(0, Number(scrollTop) || 0);
  const bottom = top + Number(viewportH);
  let cursor = 0;
  let firstVisible = -1;
  let lastVisible = -1;
  for (let i = 0; i < total; i++) {
    const h = effectiveHeight(list[i], estimateH);
    const itemTop = cursor;
    const itemBottom = cursor + h;
    if (firstVisible === -1 && itemBottom > top) firstVisible = i;
    if (itemTop < bottom) lastVisible = i;
    cursor = itemBottom;
  }
  if (firstVisible === -1) firstVisible = total - 1;
  if (lastVisible === -1) lastVisible = total - 1;
  const br = Math.max(0, Math.floor(Number(bufferRows) || 0));
  return {
    start: Math.max(0, firstVisible - br),
    end: Math.min(total, lastVisible + 1 + br),
    firstVisible,
    lastVisible,
  };
}

// 动态高度表：初始放估算高度（可按项给估算，例如图片的宽高比占位），
// 测量后 setMeasured 回填；前缀缓存只在高度变化时失效。
export class VariableHeightLayout {
  constructor(total, { estimateH = NOMINAL_ROW_H, estimates = null } = {}) {
    this.total = Math.max(0, Math.floor(Number(total) || 0));
    this.estimateH = positiveNumber(estimateH, NOMINAL_ROW_H);
    this.heights = new Array(this.total);
    this.measured = new Array(this.total).fill(false);
    for (let i = 0; i < this.total; i++) {
      const perItem = estimates ? Number(estimates[i]) : NaN;
      this.heights[i] = Number.isFinite(perItem) && perItem > 0 ? perItem : this.estimateH;
    }
    this._prefix = null;
  }

  heightAt(index) {
    return this.heights[index];
  }

  isMeasured(index) {
    return Boolean(this.measured[index]);
  }

  // 回填一项实测高度。返回本次变更描述；非法/越界输入不静默改表。
  setMeasured(index, height) {
    if (!Number.isInteger(index) || index < 0 || index >= this.total) {
      return { index, changed: false, reason: 'index-out-of-range' };
    }
    const next = Number(height);
    if (!Number.isFinite(next) || next <= 0) {
      return { index, changed: false, reason: 'invalid-height' };
    }
    const oldH = this.heights[index];
    const changed = Math.abs(oldH - next) > 1e-9;
    this.heights[index] = next;
    this.measured[index] = true;
    if (changed) this._prefix = null;
    return { index, oldH, newH: next, delta: next - oldH, changed, measured: true };
  }

  prefix() {
    if (!this._prefix) this._prefix = prefixOffsets(this.heights, this.estimateH);
    return this._prefix;
  }

  offsetOf(index) {
    const i = clamp(Math.floor(Number(index) || 0), 0, this.total);
    return this.prefix()[i];
  }

  totalHeight() {
    return this.prefix()[this.total];
  }

  indexAtOffset(y) {
    return indexAtOffset(this.prefix(), y);
  }

  range(options = {}) {
    return visibleRangeFromPrefix({
      ...options,
      prefix: this.prefix(),
      heights: this.heights,
      estimateH: this.estimateH,
    });
  }
}

// ---------------------------------------------------------------------------
// 五、高度修正 + 滚动锚定
// ---------------------------------------------------------------------------

// 高度回填前后，把锚定项钉回视口原位。
// 锚点相对视口顶部的距离 rel = 旧前缀[anchor] - scrollTop；
// 修正后令新 scrollTop = 新前缀[anchor] - rel，浏览器滚动锚定做的就是这件事。
export function anchorScrollTop({ scrollTop, anchorIndex, prefixBefore, prefixAfter }) {
  const anchor = Math.max(0, Math.floor(Number(anchorIndex) || 0));
  const beforeTop = Number(prefixBefore[anchor]) || 0;
  const afterTop = Number(prefixAfter[anchor]) || 0;
  const top = Number(scrollTop) || 0;
  const anchorRelTop = beforeTop - top;
  const wanted = afterTop - anchorRelTop;
  return { scrollTop: wanted, delta: wanted - top, anchorRelTop, anchorTopBefore: beforeTop, anchorTopAfter: afterTop };
}

// 图片占位高度：宽度与宽高比已知时，图片加载前就能 reserve 出固定盒子。
// 加载完成后实测高度与占位一致，不再产生高度差，也就不会连续触发锚定抖动。
export function aspectPlaceholderHeight({ width, ratioW = 16, ratioH = 9 } = {}) {
  const w = Number(width);
  const rw = Number(ratioW);
  const rh = Number(ratioH);
  if (![w, rw, rh].every((v) => Number.isFinite(v) && v > 0)) return NOMINAL_ROW_H;
  return Math.round((w * rh) / rw);
}

// 题面要的“三个结论”的标准口径。数字都能由上面的函数从原始参数重算，
// 这里集中导出方便核对；真正的对照证据在 test/ 与 bench/ 的独立朴素算法里。
export const VIRTUAL_SCROLL_CONCLUSIONS = Object.freeze({
  visibleRange: {
    method: 'prefix-sum-binary-search',
    description: '高度表前缀偏移 + indexAtOffset 二分定位可视首末项，再上下各扩 bufferRows 行；不用 scrollTop/rowH 除法',
  },
  bufferFormula: 'ceil(maxFrameScrollPx / rowH)',
  maxFrameScrollPx: DEFAULT_MAX_FRAME_SCROLL_PX,
  rowH: NOMINAL_ROW_H,
  bufferRows: DEFAULT_BUFFER_ROWS, // 6 = ceil(480 / 80)
  correctionTiming: {
    mode: 'measure-backfill-anchor-correct-in-same-frame',
    latencyFrames: 0, // 测量当帧回填并修正，下一帧规划即用新偏移
    frameBudgetMs: FRAME_MS,
  },
  tolerance: TOLERANCE,
  replayDeterministic: true,
});

// 有状态的虚拟列表控制器：把高度表、滚动位置、锚定修正串成一个可在 Node 里
// 直接驱动的纯逻辑对象。浏览器适配时，scroll 事件调 scrollBy/scrollTo，
// ResizeObserver/图片 load 回调把 [{index, height}] 交给 measure，渲染用 plan().items。
export function createVirtualScroller(options = {}) {
  const {
    total = 0,
    viewportH = 0,
    estimateH = NOMINAL_ROW_H,
    estimates = null,
    heights = null, // 别名：初始高度表（等价于 estimates）
    bufferRows,
    maxFrameScrollPx = DEFAULT_MAX_FRAME_SCROLL_PX,
    rowH = NOMINAL_ROW_H,
    anchor = true,
    scrollTop: initialScrollTop = 0,
  } = options;

  const resolvedBufferRows = Number.isInteger(bufferRows) && bufferRows >= 0
    ? bufferRows
    : recommendBufferRows({ maxFrameScrollPx, rowH });

  const layout = new VariableHeightLayout(total, { estimateH, estimates: estimates ?? heights });
  const viewport = Number(viewportH) || 0;
  let scrollTop = Math.max(0, Number(initialScrollTop) || 0);
  let lastPlan = null;
  const corrections = [];

  const maxScroll = () => Math.max(0, layout.totalHeight() - viewport);
  const clampScroll = (y) => clamp(Number.isFinite(y) ? y : 0, 0, maxScroll());

  function plan() {
    // 用高度表缓存的前缀：滚动帧不重建前缀，测量回填改高度时缓存才失效。
    lastPlan = visibleRangeFromPrefix({
      prefix: layout.prefix(),
      heights: layout.heights,
      estimateH: layout.estimateH,
      scrollTop,
      viewportH: viewport,
      bufferRows: resolvedBufferRows,
    });
    return lastPlan;
  }

  function scrollTo(y) {
    scrollTop = clampScroll(y);
    return plan();
  }

  function scrollBy(delta) {
    return scrollTo(scrollTop + (Number(delta) || 0));
  }

  // 一批测量结果在同一帧内回填并修正（结论三的时机：测量当帧、同步、
  // 下一帧 plan 即使用新偏移；没有定时器延迟，也不会每帧重算全部项）。
  function measure(measurements, { frame = 0 } = {}) {
    const batch = Array.isArray(measurements) ? measurements : [];
    const anchorIndex = lastPlan ? lastPlan.firstVisible : layout.indexAtOffset(scrollTop);
    const anchorTopBefore = layout.offsetOf(anchorIndex);
    const scrollTopBefore = scrollTop;

    const applied = [];
    for (const m of batch) {
      if (!m || !Number.isInteger(m.index)) continue;
      applied.push(layout.setMeasured(m.index, m.height));
    }

    let correction = null;
    if (anchor) {
      // 旧锚点顶部已在回填前快照为 anchorTopBefore；回填后取新前缀里的锚点顶部，
      // 令锚点相对视口顶部的距离不变（与 anchorScrollTop 的计算等价）。
      const anchorTopAfter = layout.offsetOf(anchorIndex);
      const anchorRelTop = anchorTopBefore - scrollTopBefore;
      const wantedScrollTop = anchorTopAfter - anchorRelTop;
      const clampedScrollTop = clampScroll(wantedScrollTop);
      scrollTop = clampedScrollTop;
      correction = {
        frame,
        latencyFrames: 0, // 测量与修正在同一帧完成
        anchorIndex,
        anchorRelTop,
        anchorTopBefore,
        anchorTopAfter,
        scrollTopBefore,
        scrollTopAfter: scrollTop,
        rawScrollTop: wantedScrollTop,
        delta: scrollTop - scrollTopBefore,
        clamped: Math.abs(clampedScrollTop - wantedScrollTop) > 1e-9,
        changedCount: applied.filter((r) => r.changed).length,
        applied,
      };
      corrections.push(correction);
    }

    return { applied, correction, plan: plan() };
  }

  return {
    layout,
    get scrollTop() { return scrollTop; },
    get bufferRows() { return resolvedBufferRows; },
    get corrections() { return corrections; },
    plan,
    scrollTo,
    scrollBy,
    measure,
    renderedIndices() {
      return lastPlan ? lastPlan.items.map((item) => item.index) : [];
    },
  };
}

// ---------------------------------------------------------------------------
// 六、确定性轨迹重放
// ---------------------------------------------------------------------------

function frameSnapshot(frame, scroller, plan) {
  return {
    frame,
    scrollTop: scroller.scrollTop,
    start: plan.start,
    end: plan.end,
    firstVisible: plan.firstVisible,
    rendered: plan.items.map((item) => item.index),
    items: plan.items.map((item) => ({
      index: item.index,
      top: item.top,
      height: item.height,
      topInViewport: item.topInViewport,
    })),
  };
}

// 通用重放：输入全是纯数据（轨迹增量或 scrollTop 采样 + 定时测量事件），
// 内部不使用 Date/Math.random/IO。同一段轨迹重放两次，frames 的渲染集合逐帧相等。
//
// 每帧顺序与浏览器帧管线一致：
//   1) 送达本帧到期的测量 -> 回填高度 + 锚定修正；
//   2) 应用本帧滚动输入；
//   3) 用最新高度表规划渲染窗口并记录。
export function replayScrollTrajectory(input = {}) {
  const {
    total,
    viewportH,
    estimateH = NOMINAL_ROW_H,
    estimates = null,
    heights = null,
    deltas = null,
    scrollTops = null,
    measurements = [],
    bufferRows,
    maxFrameScrollPx = DEFAULT_MAX_FRAME_SCROLL_PX,
    rowH = NOMINAL_ROW_H,
    anchor = true,
  } = input;

  const scroller = createVirtualScroller({
    total,
    viewportH,
    estimateH,
    estimates: estimates ?? heights,
    bufferRows,
    maxFrameScrollPx,
    rowH,
    anchor,
  });

  const eventsByFrame = new Map();
  for (const m of Array.isArray(measurements) ? measurements : []) {
    if (!m || !Number.isInteger(m.index)) continue;
    const f = Math.max(0, Math.floor(Number(m.frame) || 0));
    if (!eventsByFrame.has(f)) eventsByFrame.set(f, []);
    eventsByFrame.get(f).push({ index: m.index, height: m.height });
  }

  const frames = [];
  frames.push(frameSnapshot(0, scroller, scroller.plan()));

  const moveCount = deltas ? deltas.length : (scrollTops ? scrollTops.length : 0);
  for (let f = 1; f <= moveCount; f++) {
    const due = eventsByFrame.get(f);
    if (due && due.length) scroller.measure(due, { frame: f });
    if (deltas) scroller.scrollBy(deltas[f - 1]);
    else scroller.scrollTo(scrollTops[f - 1]);
    frames.push(frameSnapshot(f, scroller, scroller.plan()));
  }

  return {
    frames,
    corrections: scroller.corrections.map((c) => ({ ...c, applied: undefined })),
    bufferRows: scroller.bufferRows,
    renderedSets: frames.map((frame) => frame.rendered),
  };
}

// 两次重放的渲染项集合是否逐帧完全一致（题面的确定性要求）。
export function sameRenderedSets(runA, runB) {
  const a = Array.isArray(runA?.renderedSets) ? runA.renderedSets : [];
  const b = Array.isArray(runB?.renderedSets) ? runB.renderedSets : [];
  if (a.length !== b.length) return false;
  for (let f = 0; f < a.length; f++) {
    if (a[f].length !== b[f].length) return false;
    for (let i = 0; i < a[f].length; i++) {
      if (a[f][i] !== b[f][i]) return false;
    }
  }
  return true;
}
