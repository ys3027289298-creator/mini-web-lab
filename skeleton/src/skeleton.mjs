
// 骨架屏
// 三个问题各自对应一块：
// 1. 布局抖动：骨架行高写死 60px，真实行高不一致，切换时平均上跳 180px（一个按钮）。
//    行高必须由首次渲染后的真实测量值定出，并按版本缓存给后续骨架使用，目标位移 < 20px。
// 2. 闪烁：数据回来太快时骨架只闪一下，250ms 以内的闪烁比空白更刺眼，用最短展示时长兜底。
// 3. 错误态：请求失败后骨架一直转。判据是请求有没有返回（settled），失败要切错误态而不是继续转。

// 人眼可察觉的闪烁阈值：短于这个时长的骨架一闪而过，不如不显示
export const MIN_DISPLAY_MS = 250;
// 可接受的最大位移：超过这个量用户就能看出跳，按钮错位的投诉正源于此
export const MAX_SHIFT_PX = 20;

// ---------- 问题二：最短展示时长 ----------

// 展示决策：一条 250ms 的边界同时兜两件事——
// 请求在 250ms 内回来：根本不显示骨架，直接上内容，避免闪；
// 骨架已经显示：至少 hold 满 250ms 再换，避免内容秒切。
export function shouldShow({ loading, waitedMs, minMs = MIN_DISPLAY_MS, contentReady, error = false }) {
  // 问题三：请求已返回且失败，骨架立刻让位给错误态，不参与最短时长
  if (error) return { show: false, reason: 'error' };
  if (!loading && contentReady) {
    return waitedMs < minMs ? { show: true, reason: 'min_time' } : { show: false };
  }
  if (!loading) return { show: false };
  return waitedMs >= minMs ? { show: true, reason: 'slow' } : { show: false, reason: 'too_fast' };
}

// 闪烁阈值：低于这个时长不显示骨架，直接空白
export function flickerGuard(waitedMs, { threshold = MIN_DISPLAY_MS } = {}) {
  return waitedMs >= threshold;
}

// ---------- 问题三：加载态 / 错误态分开，判据是请求有没有返回 ----------

// 视图状态机：
// idle      还没发请求
// pending   请求在途，未返回——骨架归这里管
// error     请求已返回且失败（settled + error），停止转圈给重试入口
// empty     请求成功但没有数据
// content   请求成功且有内容
export function viewState({ started, settled, error, hasData }) {
  if (!started) return 'idle';
  if (!settled) return 'pending';
  if (error) return 'error';
  return hasData ? 'content' : 'empty';
}

// ---------- 问题一：行高由真实测量值定出，渲染后测量、按版本缓存 ----------

// 高度档案缓存：测量在客户端做、列表数据来自服务端接口，测量值存本地缓存、随版本发布。
// 带上 version：布局改版后旧测量值整体作废，不会拿上一版的行高渲染这一版的骨架。
export function createHeightProfileCache({ version = 'v1', storage = new Map() } = {}) {
  const keyOf = (key) => `skeleton:profile:${version}:${key}`;
  const read = (k) => (storage instanceof Map ? storage.get(k) : storage.getItem(k));
  const write = (k, v) => (storage instanceof Map ? storage.set(k, v) : storage.setItem(k, v));
  const drop = (k) => (storage instanceof Map ? storage.delete(k) : storage.removeItem(k));
  return {
    // 同一页面重放两次必须给出同样的骨架高度；返回 cached 字段表明值来自缓存而非当场测量
    get(key) {
      const raw = read(keyOf(key));
      if (raw == null) return { hit: false };
      const profile = storage instanceof Map ? raw : JSON.parse(raw);
      return { hit: true, profile, cached: true };
    },
    set(key, profile) {
      const rec = { ...profile, measuredAt: profile.measuredAt ?? Date.now(), version };
      write(keyOf(key), storage instanceof Map ? rec : JSON.stringify(rec));
      return rec;
    },
    invalidate(key) {
      if (key === undefined) {
        const prefix = `skeleton:profile:${version}:`;
        const keys = storage instanceof Map ? [...storage.keys()] : [];
        for (const k of storage instanceof Map ? keys : []) if (k.startsWith(prefix)) drop(k);
        return;
      }
      drop(keyOf(key));
    },
  };
}

// 测量时机：必须在首次渲染之后。用两层 rAF 等首帧真正画完（字体、布局都已落地），
// 在渲染之前测量会拿到 0 或占位值，同一页面重放两次高度不一致就是这个原因。
// 浏览器注入 requestAnimationFrame；无 rAF 的环境退回 setTimeout。
export function afterFirstPaint({ raf = (cb) => setTimeout(cb, 0) } = {}) {
  return new Promise((resolve) => {
    raf(() => raf(() => resolve()));
  });
}

// 从真实列表节点量出高度档案。selector 取每一行节点，读 getBoundingClientRect 拿高度与行间距。
// 混排内容（图片行、表格行高度不同）逐行测量，不能用一个写死的 60px 套全部行。
export function measureProfile(rootEl, { selector = '[data-row]', dpr = 1, now = () => Date.now() } = {}) {
  const rows = [...rootEl.querySelectorAll(selector)];
  if (!rows.length) return null;
  const heights = rows.map((el) => roundPx(el.getBoundingClientRect().height, dpr));
  const gap = rows.length > 1 ? roundPx(rowGap(rows[0], rows[1]), dpr) : 0;
  return {
    rows: heights.length,
    heights,                       // 每行各自的真实高度，图片行/表格行不一样高时各自留档
    rowHeight: avg(heights),       // 同构列表的单行估值
    gap,
    totalHeight: heights.reduce((s, h) => s + h, 0) + gap * (heights.length - 1),
    measuredAt: now(),
  };
}

// 读缓存，未命中则等首帧后测量并回写。返回的 cached 标明高度来源，便于排查“两次重放不一致”。
export async function getOrMeasureProfile(key, { cache, rootEl, raf, ...measureOpts } = {}) {
  const hit = cache.get(key);
  if (hit.hit) return { profile: hit.profile, cached: true };
  await afterFirstPaint({ raf });
  const profile = measureProfile(rootEl, measureOpts);
  if (!profile) return { profile: null, cached: false };
  cache.set(key, profile);
  return { profile, cached: false };
}

// 骨架总高：按测量档案逐行还原，而不是 rows × 固定行高
export function skeletonHeight(profile) {
  if (!profile) return null;
  if (profile.heights) {
    return profile.heights.reduce((s, h) => s + h, 0) + (profile.gap || 0) * (profile.heights.length - 1);
  }
  return blockHeight(profile.rowHeight, profile.rows, profile.gap || 0);
}

// 位移量：骨架总高减去真实内容总高，差值就是切换那一帧的位移
export function layoutShift(skeletonTotal, contentTotal) {
  return Math.abs(skeletonTotal - contentTotal);
}

// 对齐是否达标：实测目标是位移降到 20px 以内
export function aligned(skeletonTotal, contentTotal, { maxShift = MAX_SHIFT_PX } = {}) {
  const shift = layoutShift(skeletonTotal, contentTotal);
  return { ok: shift <= maxShift, shift };
}

// 混排图片：图片高度要等加载完才知道，渲染前量不到。
// 已知宽高比时按容器宽度预留高度，把不确定性在骨架阶段就消掉；
// 没有比例只能等 load，此时 pending 为真，测量要推迟到图片加载之后。
export function imageReserve({ width, aspectRatio, loaded = false }) {
  if (loaded) return { height: null, pending: false };
  if (aspectRatio > 0) return { height: roundPx(width / aspectRatio), pending: false };
  return { height: null, pending: true };
}

// 档案是否可用于骨架：还有图片没加载完时高度未定，不能当测量值缓存
export function profileStable(profile, { pendingImages = 0 } = {}) {
  if (!profile) return { ok: false, reason: 'no_profile' };
  if (pendingImages > 0) return { ok: false, reason: 'images_pending' };
  if (!profile.heights || !profile.heights.every((h) => h > 0)) return { ok: false, reason: 'zero_height' };
  return { ok: true };
}

// 切换帧：骨架与内容的替换必须落在同一帧（16ms 内）完成，先卸骨架再渲染内容会露出一帧空白
export function swapFrame({ loaded, painted, skeletonTotal, contentTotal, maxShift = MAX_SHIFT_PX }) {
  if (!loaded) return { phase: 'shimmer' };
  if (!painted) return { phase: 'holding' }; // 内容已加载但首帧未画完，骨架继续 hold，不提前卸
  const { ok, shift } = aligned(skeletonTotal, contentTotal, { maxShift });
  return { phase: 'content', aligned: ok, shift };
}

// ---------- 决策：显示骨架（可能抖）还是不显示（白屏），两条路各算一次 ----------

// 两条路的代价都折算成可感知分：
// 白屏代价随等待时长线性增长；骨架代价主要来自切换位移，位移在阈值内时接近零。
export function chooseStrategy({ waitMs, skeletonTotal, contentTotal, minMs = MIN_DISPLAY_MS, maxShift = MAX_SHIFT_PX, blankWeight = 1, jankWeight = 4 } = {}) {
  const blank = { strategy: 'blank', cost: waitMs * blankWeight };
  if (waitMs < minMs) return { ...blank, reason: 'too_fast' }; // 快于闪烁阈值，骨架必闪，直接空白
  const shift = layoutShift(skeletonTotal, contentTotal);
  const jankPenalty = Math.max(0, shift - maxShift) * jankWeight;
  const skeleton = { strategy: 'skeleton', cost: jankPenalty, shift };
  return skeleton.cost <= blank.cost
    ? { ...skeleton, reason: 'aligned' }
    : { ...blank, reason: 'jank_worse' };
}

// ---------- 既有形状/块高工具，保留 ----------

// 形状：骨架的块数应与真实内容的块数接近，差太多会在加载完成时跳一下
export function shape(real) {
  if (!real || !real.items) return { rows: 3, ratio: 1 };
  return { rows: Math.min(10, real.items), ratio: real.items > 10 ? 10 / real.items : 1 };
}

// 高度：骨架块的高度要按真实行高算，不能拍一个固定值
export function blockHeight(lineHeight, lines = 3, gap = 8) {
  return lines * lineHeight + (lines - 1) * gap;
}

function avg(xs) {
  return xs.reduce((s, x) => s + x, 0) / xs.length;
}

function rowGap(a, b) {
  const ra = a.getBoundingClientRect();
  const rb = b.getBoundingClientRect();
  return rb.top - (ra.top + ra.height);
}

// 按设备像素比取整：小数像素会让文字发虚
function roundPx(px, dpr = 1) {
  if (!(dpr > 0)) return Math.round(px);
  return Math.round(px * dpr) / dpr;
}
