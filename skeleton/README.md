# skeleton

骨架屏。针对三个线上问题：

1. **布局抖动（点错按钮，周均 200+ 投诉）**：骨架行高写死 60px，真实图片行/表格行高度不同，
   切换帧平均上跳 180px（正好一个按钮）。`measureProfile` 在首次渲染之后（双层 rAF）逐行测量真实高度，
   `createHeightProfileCache` 按版本把高度档案缓存到本地，后续骨架按档案还原总高，位移目标 < 20px
   （`MAX_SHIFT_PX`，由 `aligned` 判定）。
2. **闪烁**：数据在 `MIN_DISPLAY_MS`（250ms，人眼可察觉闪烁阈值）内回来时不显示骨架直接上内容；
   骨架已显示则至少 hold 满 250ms（`shouldShow` / `flickerGuard`）。
3. **错误态**：`viewState` 以「请求有没有返回（settled）」为判据，把 `pending`（骨架转圈）和
   `error`（停止转圈、给重试）分开。

混排图片高度要等加载完才知道：有宽高比时 `imageReserve` 在骨架阶段预留高度；没有则 `profileStable`
阻止在图片未就绪时缓存测量值。`chooseStrategy` 对白屏（等待时长代价）和骨架（超阈值位移的抖动代价）
两条路各算一次再选。

`node --test` 跑自检。
