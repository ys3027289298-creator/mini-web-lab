// FLIP 动画补偿：First（变更前矩形）-> Last（变更后矩形）-> Invert（反向 transform）-> Play（归位）。
// 纯计算 + 可注入时钟的播放器，Node 下可确定性测试；浏览器里用 FlipPlayer + rAF 或直接用 flipKeyframes 调 element.animate。

export const easeOutCubic = (t) => 1 - (1 - t) ** 3;
export const easeInOutCubic = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

const clamp01 = (p) => Math.min(1, Math.max(0, p));

function entriesOf(rects) {
  if (!rects) return [];
  return rects instanceof Map ? [...rects.entries()] : Object.entries(rects);
}
function rectOf(rects, id) {
  return rects instanceof Map ? rects.get(id) : rects?.[id];
}

/**
 * 由前后两组矩形（同一坐标系，通常是 getBoundingClientRect 的视口坐标）算每个存活节点的反向补偿。
 * 只处理 first 与 last 都存在的 id —— 新增项走 enter 动画，删除项走 exit 动画。
 * tx/ty 是「起点视觉位置 - 终点布局位置」：初始把元素平移 tx,ty 后，它恰好画在变更前的位置。
 */
export function computeFlips(firstRects, lastRects) {
  const flips = new Map();
  for (const [id, last] of entriesOf(lastRects)) {
    const first = rectOf(firstRects, id);
    if (!first || !last) continue;
    const tx = first.x - last.x;
    const ty = first.y - last.y;
    const sx = last.width > 0 ? first.width / last.width : 1;
    const sy = last.height > 0 ? first.height / last.height : 1;
    if (
      Math.abs(tx) > 1e-6 ||
      Math.abs(ty) > 1e-6 ||
      Math.abs(sx - 1) > 1e-6 ||
      Math.abs(sy - 1) > 1e-6
    ) {
      flips.set(id, { id, tx, ty, sx, sy });
    }
  }
  return flips;
}

/** 进度 p∈[0,1] 时某条 flip 应有的 transform 状态（p=0 全补偿=旧位置，p=1 归位=新位置）。 */
export function frameTransform(flip, progress, ease = easeOutCubic) {
  const t = ease(clamp01(progress));
  // `|| 0` 把终点处的 -0 归一化为 +0，避免 strictEqual/deepStrictEqual 误判。
  const tx = (flip.tx * (1 - t)) || 0;
  const ty = (flip.ty * (1 - t)) || 0;
  const sx = 1 + (flip.sx - 1) * (1 - t);
  const sy = 1 + (flip.sy - 1) * (1 - t);
  return {
    tx,
    ty,
    sx,
    sy,
    transform: `translate3d(${tx.toFixed(3)}px, ${ty.toFixed(3)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`,
  };
}

/** 生成 WAAPI 关键帧：从反向补偿（旧视觉位）到无变换（新布局位）。 */
export function flipKeyframes(flip) {
  return [
    {
      transform: `translate(${flip.tx}px, ${flip.ty}px) scale(${flip.sx}, ${flip.sy})`,
      offset: 0,
    },
    { transform: 'translate(0px, 0px) scale(1, 1)', offset: 1 },
  ];
}

/**
 * 确定性 FLIP 播放器：不自己碰 rAF，由外部用时间戳驱动 tick(now)，
 * 测试里可手动推进；浏览器里用 requestAnimationFrame 循环驱动即可。
 * render(id, frame, flip) 负责把 frame.transform 写到 DOM（或交给 WAAPI）。
 */
export class FlipPlayer {
  constructor(flips, { duration = 240, ease = easeOutCubic, reducedMotion = false, render } = {}) {
    this.flips = flips instanceof Map ? flips : new Map(entriesOf(flips));
    this.duration = duration;
    this.ease = ease;
    this.reducedMotion = reducedMotion;
    this.render = render ?? (() => {});
    this.startTime = 0;
    this.finished = false;
    this.cancelled = false;
  }

  start(now = 0) {
    this.startTime = now;
    if (this.reducedMotion || this.duration <= 0) {
      this.renderAt(1);
      this.finished = true;
    } else {
      this.renderAt(0);
    }
    return this;
  }

  progressAt(now) {
    if (this.duration <= 0) return 1;
    return clamp01((now - this.startTime) / this.duration);
  }

  tick(now) {
    if (this.finished || this.cancelled) return 1;
    const p = this.progressAt(now);
    this.renderAt(p);
    if (p >= 1) this.finished = true;
    return p;
  }

  renderAt(p) {
    for (const flip of this.flips.values()) {
      this.render(flip.id, frameTransform(flip, p, this.ease), flip);
    }
  }

  /** 中断当前动画：下一次重排应先记录「当前视觉位置」作为新的 First，再建一条新 FLIP。 */
  cancel() {
    this.cancelled = true;
  }
}

/**
 * 浏览器便捷入口：用 rAF 驱动 FlipPlayer。schedule 可注入（测试用假调度）。
 * 减少动效或零时长时直接渲染终态并 resolve —— 与 animation 模块的降级语义一致。
 */
export function playFlip(flips, options = {}, schedule) {
  const player = new FlipPlayer(flips, options);
  const scheduler =
    schedule ??
    ((cb) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(cb) : 0));
  return new Promise((resolve) => {
    player.start(options.now ?? 0);
    if (player.finished) {
      resolve(player);
      return;
    }
    const loop = (now) => {
      if (player.cancelled) {
        resolve(player);
        return;
      }
      player.tick(now);
      if (player.finished) resolve(player);
      else scheduler(loop);
    };
    scheduler(loop);
  });
}
