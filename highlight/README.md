# highlight

代码高亮：分词、关键字、字符串、注释、转义与渲染。`node --test` 跑自检。

## 转义只有一份实现

`src/escape.mjs` 是转义的唯一来源：转义表、`escapeHtml` / `unescapeHtml`、以及不变量校验。`src/highlight.mjs` 的 `render` 只从它导入 `escapeHtml`。

- **时机**：转义在把 `token.text` 拼进 `<span …>` 模板之前完成，代码里的 `</script>` 只会成为 `&lt;/script&gt;`。
- **不变量**：`countEscapedAngleBrackets(render(tokenize(code))) === countAngleBrackets(code)`——输出里被转义的尖括号数等于输入里的尖括号数，不新增也不减少（`escapeInvariant`）；`renderAudit` 另确认输出中没有结构标签以外的裸尖括号。
- **反斜杠**：`\` → `&#92;`。它在 HTML 文本里不特殊，但内容会被再次放进模板字符串 / 内联脚本等上下文，那里反斜杠开启转义序列；两端规则必须含它，否则客户端重渲染与服务端渲染结果不同。
- **两端同源**：`renderServer` 与 `renderClient` 是同一个函数引用；`renderTwice` 断言同一段代码渲染两次逐字节相同。
- **路径取舍**：`compareRenderStrategies` 按「复杂度 × 安全性」比较「渲染前转义」与「文本节点插入」。两条路径注入语料泄漏数都为 0，渲染前转义只需一个纯函数即覆盖两端，复杂度 1 vs 4，故选它。

## 复制与折叠

- `copyText(code, { lineNumbers })`：复制源永远是原始代码，不复用渲染结果；`withLineNumbers` / `stripLineNumbers` 按行增删行号，缩进逐字符保留。`copyFromRendered` 仅是拿不到源码时的兜底。
- `collapseByViewport(code, { viewportHeight, lineHeight, screens, expanded })`：可见行数 `= floor(viewportHeight / lineHeight) × screens`，默认两屏；超出部分按整行收起。

`src/escape.mjs` 相关自检在 `test/escape.test.mjs`，复制与折叠在 `test/copy-collapse.test.mjs`。
