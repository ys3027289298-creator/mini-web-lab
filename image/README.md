# image

`node --test` 跑自检。构建实测：`node pipeline/build-images.mjs --src <源图目录> --out <产物目录>`。

## 三个结论

### 1. 尺寸档位：三档 [360, 720, 1440]（物理像素宽，2 倍几何级数）

档数由「相邻档宽度差是否肉眼可辨」决定，取可辨宽度比 r=2（宽度差 ≥50% 才可辨）：

```
n = 1 + floor( ln(Wmax / Wmin) / ln(r) )
  = 1 + floor( ln(1440 / 360) / ln 2 ) = 3
Wi = Wmin × r^i  →  360, 720, 1440
```

选档：`need = ceil(显示宽 CSS × min(dpr, 3))`，**向上取整到最近一档**避免模糊；超出最大档取最大档。
例：375 CSS × dpr2 = 750 → 1440 档；1200 CSS × dpr1 = 1200 → 1440 档。
函数：`sizeTiers()`、`pickResponsive()`、`tierCountForRange()`。

### 2. 懒加载阈值：默认 150px，夹在 [100, 600]

```
margin = clamp(RTT × 滚动速度, 100, 600)
       = clamp(0.100s × 1500px/s, 100, 600) = 150px
```

RTT=100ms（4G 典型）、滚动速度 1500px/s（快速滚动保守值）。太近滚到才加载会白屏（下限 100），
太远失去懒加载意义（上限 600，如 3G RTT=300ms 时触顶）。函数：`lazyMargin()`、`shouldLoad()`。
**反例已规避**：首屏大图在视口内，不挂 `loading=lazy`，改用 `<link rel=preload fetchpriority=high>`（`buildPreloadLink()`）。

### 3. 格式协商：按 Accept 头多格式并存 avif → webp → jpeg

`negotiateFormat(accept)`：含 `image/avif` 给 avif，否则含 `image/webp` 给 webp，再否则 jpeg（`q=0` 视为不支持）。
质量按内容类型分（归一化标尺，越大越好；avif 的 CRF 反向标尺由构建脚本换算）：

| 内容 | jpeg | webp | avif |
|---|---|---|---|
| photo 照片（人脸可适度压缩） | 72 | 68 | 48 |
| graphic 截图/图表（文字锐利优先） | 88 | 85 | 62 |

函数：`negotiateFormat()`、`qualityFor()`、`selectImage()`（一次给出 档位+格式+质量 三元组，纯函数）。

## 两种格式策略实测对照（ffmpeg 真实编码，首屏 1440w 照片）

| 策略 | 构建耗时 | 编码产物数 | avif 客户端首屏字节 | webp 客户端 | 老设备(jpeg) |
|---|---|---|---|---|---|
| webp-only（+jpeg 回退） | ~1.0s | 12 | 41,742（回落 webp） | 41,742 | 85,717 |
| multi-format（avif/webp/jpeg） | ~3.3s | 18 | **17,400** | 41,742 | 85,717 |

排序键：先首屏传输量、再构建耗时（`rankStrategies()`）。**选 multi-format**：avif 客户端首屏省 58%（17.4KB vs 41.7KB），
代价是构建慢约 3 倍、多维护一份 avif 产物；webp-only 仅在构建资源严重受限时才反超。
首屏字节差 2.4 倍，±20% 扰动下排序不翻转（有单测保护）。

## 防布局位移（CLS）

宽高比占位从原始尺寸算出、不写死：`aspectBox(1920,1080) → aspect-ratio:16/9`，配合 width/height 属性，
图片加载完不撑开布局。

## 可重放

- 策略函数全部纯函数，`selectImage` 对同批请求重放两次结果完全一致（单测固化）。
- 构建产物确定性：ffmpeg 同版本同输入编码字节一致，两次构建的 `manifest.json`（全产物 sha256）、
  `choices.jsonl`、`demo.html` 逐字节相同；仅 `timing.json` 的墙钟耗时有正常波动，且不参与首键排序。
