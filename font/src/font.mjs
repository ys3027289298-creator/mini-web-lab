
// 字体加载：首屏差异拆分、等待策略判定、字形安全、三方案排序、判据稳定性

// 首屏差异 = 字体下载耗时 + 等待策略的阻塞时长；阻塞占比说明差在哪
export function splitFirstScreen(downloadMs, blockMs) {
  if (!Number.isFinite(downloadMs) || !Number.isFinite(blockMs) || downloadMs < 0 || blockMs < 0) return null;
  const totalMs = downloadMs + blockMs;
  return { downloadMs, blockMs, totalMs, blockShare: totalMs ? blockMs / totalMs : 0 };
}

// 判据：阻塞超过一次视觉切换的成本，就该先上系统字体（FOUT），否则继续等（FOIT）
export function choosePolicy({ blockMs, switchCostMs = 150 } = {}) {
  if (!Number.isFinite(blockMs) || blockMs < 0) return null;
  if (!Number.isFinite(switchCostMs) || switchCostMs < 0) return null;
  return blockMs > switchCostMs ? 'fout' : 'wait';
}

// 字形差异：同一段文本在两套字体下的总宽度差
export function glyphDelta(widthA, widthB) {
  if (!Number.isFinite(widthA) || !Number.isFinite(widthB)) return null;
  return Math.abs(widthA - widthB);
}

// 阈值是一个字宽：差值严格小于它才允许切换，不另设常量
export function glyphSafe({ widthA, widthB, charWidth } = {}) {
  const d = glyphDelta(widthA, widthB);
  if (d == null || !Number.isFinite(charWidth) || charWidth <= 0) return false;
  return d < charWidth;
}

// 一个字宽从实测来：同一段文本的渲染宽度按字数摊开
export function charWidth(textWidth, charCount) {
  if (!Number.isFinite(textWidth) || textWidth < 0 || !(charCount > 0)) return -1;
  return textWidth / charCount;
}

// 首屏耗时：等字体的方案把下载算在内；先上系统字体的方案下载不阻塞首屏
export function firstScreenMs({ waitForFont, downloadMs = 0, blockMs = 0 } = {}) {
  if (!Number.isFinite(downloadMs) || !Number.isFinite(blockMs)) return null;
  if (downloadMs < 0 || blockMs < 0) return null;
  return (waitForFont ? downloadMs : 0) + blockMs;
}

// 三方案统一排序：先比首屏耗时，再比视觉切换次数
export function rankStrategies(strategies = []) {
  return [...strategies]
    .map((s) => ({ ...s, firstScreenMs: firstScreenMs(s) }))
    .filter((s) => s.firstScreenMs != null)
    .sort((a, b) => a.firstScreenMs - b.firstScreenMs || a.switches - b.switches);
}

export function chooseStrategy(strategies = []) {
  return rankStrategies(strategies)[0] ?? null;
}

// 完整判据：拆差异 → 等待策略 → 字形确认 → 动作
export function evaluatePlan({ downloadMs, blockMs, switchCostMs = 150, widthA, widthB, charWidth } = {}) {
  const split = splitFirstScreen(downloadMs, blockMs);
  if (!split) return null;
  const policy = choosePolicy({ blockMs, switchCostMs });
  const safe = glyphSafe({ widthA, widthB, charWidth });
  return {
    ...split,
    policy,
    glyphSafe: safe,
    // 策略建议 FOUT 且字形安全时，才真正切换
    action: policy === 'fout' && safe ? 'fout' : 'wait',
  };
}

// 判据稳定：同一段文本重复测量、或换样本句，结论都不能翻转
export function sameVerdict(plans) {
  const actions = plans.filter(Boolean).map((p) => p.action);
  if (!actions.length) return { stable: false, action: null };
  return { stable: actions.every((a) => a === actions[0]), action: actions[0] };
}
