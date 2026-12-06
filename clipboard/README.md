# clipboard

剪贴板：写权限、降级、富文本载荷、粘贴清洗、纯文本复制。`node --test` 跑自检。

- 代码块复制只提供纯文本：`codePayload` 返回 `{'text/plain': …}`，不提供 `text/html` 副本，避免把 `tok-*` 高亮标签带进剪贴板。
- 纯文本来源是原始代码（`plainCopy`），不经过渲染；带行号时 `stripLineNumbers` 按行剥离行首「数字 + 分隔符」，正文里的数字不受影响，剥离后缩进逐字符保留。
- `truncateLines` 按整行截断，不切断缩进块。

自检在 `test/clipboard.test.mjs` 与 `test/code-copy.test.mjs`。
