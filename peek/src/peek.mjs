
// 横滑标签容器：边缘露出。用户不知道右边还有东西时，第四个标签之后不会有人碰
// 露出比例 = 露出部分宽度 / 单个标签宽度；低于阈值等于没有提示
export const PEEK_RATIO_THRESHOLD = 0.15;

// 露出宽度：容器宽度减去已显示部分，剩多少露出多少
export function peekWidth(containerWidth, visibleWidth) {
  return Math.max(0, containerWidth - visibleWidth);
}

// 露出比例：被截断的下一个标签露出了自身宽度的多少
export function peekRatio(containerWidth, visibleWidth, tabWidth) {
  if (!(tabWidth > 0)) return 0;
  return peekWidth(containerWidth, visibleWidth) / tabWidth;
}

// 低于 15% 等于没有提示，正好 15% 算有提示
export function hasPeek(containerWidth, visibleWidth, tabWidth, {
  threshold = PEEK_RATIO_THRESHOLD,
} = {}) {
  return peekRatio(containerWidth, visibleWidth, tabWidth) >= threshold;
}

// 第一屏排布：逐个标签铺，铺不下的第一个就是被截断的标签
// tabWidths 为每个标签的宽度，返回完整显示数和第一个截断位（没有截断时为 -1）
export function firstScreen(tabWidths, containerWidth) {
  let usedWidth = 0;
  let fullyVisible = 0;
  for (const w of tabWidths) {
    if (usedWidth + w > containerWidth) break;
    usedWidth += w;
    fullyVisible += 1;
  }
  const clippedIndex = fullyVisible < tabWidths.length ? fullyVisible : -1;
  return {
    fullyVisible,
    clippedIndex,
    usedWidth,
    peek: peekWidth(containerWidth, usedWidth),
  };
}

// 截断位的露出是否足以提示右侧还有标签
export function clippedTagHint(tabWidths, containerWidth, options) {
  const layout = firstScreen(tabWidths, containerWidth);
  if (layout.clippedIndex < 0) {
    return { ...layout, ratio: 0, hint: false };
  }
  const ratio = peekRatio(containerWidth, layout.usedWidth, tabWidths[layout.clippedIndex]);
  return {
    ...layout,
    ratio,
    hint: ratio >= (options?.threshold ?? PEEK_RATIO_THRESHOLD),
  };
}
