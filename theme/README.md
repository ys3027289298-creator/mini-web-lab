# theme

主题 token 解析、深色派生、WCAG 对比度校验，以及暗色模式图标适配
（复杂度分流、保色相反色策略、照片遮罩对比度反解、确定性主题切换）。

## 自检

```bash
node --test                      # 仓库全部模块（含 theme/test/theme-scenario.test.mjs）
node --test theme/test/          # 仅 theme 模块
node theme/bench/scrim-report.mjs # 三结论可复现报告 + 末尾断言（退出码 0）
```

## 主要导出（`src/theme.mjs`）

- token / 对比度：`resolveTokens`、`resolveVar`、`resolveColorTable`、
  `resolveTheme`、`toggleThemeName`、`luminance`、`contrast`、`meetsAA`、
  `invertLightness`（朴素补色，保留为被否定的基线）。
- 颜色空间：`hexToRgb`、`rgbToHex`、`hexToHsl`、`hslToHex`、`hueDistance`、
  `rgbaFromHex`、`compositeOverHex`。
- 图标适配：`ICON_COMPLEXITY_LIMIT`（8）、`MAX_HUE_SHIFT_DEG`（15）、
  `WCAG_BODY_CONTRAST`（4.5）、`ICON_ROUTE`、`iconComplexity`、
  `recommendIconRoute`（别名 `routeIcon`）、`huePreservingInvert`、
  `hueLockedLift`、`brandTransformIsSafe`、`solveScrimOpacity`
  （别名 `solveOverlayOpacity`）、`targetBackgroundLuminance`、`adaptIcon`、
  `THEME_PRESETS`。

## 场景规格

`src/scenario.mjs` 提供固定图标清单、canonical 照片场景与 `CONCLUSIONS`
（三个交付数字均由公式导出）；设计推导与容差带见 [`DESIGN.md`](./DESIGN.md)，
可执行验收见 `test/theme-scenario.test.mjs`。
