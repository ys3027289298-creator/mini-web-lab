# codeblock

技术博客代码块的渲染管线：把「白屏 → 二次渲染不一致 → 粘贴卡住 → 复制带标签 → 长代码撑破页面」这条故障链上的修复串成一条可审计的链路。纯逻辑、零依赖、Node ESM。

```bash
node --test codeblock/test/codeblock.test.mjs   # 12 条集成自检
npm test                                        # 全仓库自检
npm run verify:codeblock                        # 重算结论并刷新 conclusions.json
```

规则不在这里重复实现，全部来自相邻模块：转义与渲染在 [`highlight/src/escape.mjs`](../highlight/src/escape.mjs)（唯一实现），粘贴清洗在 [`richtext/src/rules.mjs`](../richtext/src/rules.mjs)，纯文本复制在 [`clipboard/src/clipboard.mjs`](../clipboard/src/clipboard.mjs)。

## 问题链路

1. **白屏。** 高亮把代码块内容拼进 HTML 再交给浏览器，拼接时没有转义。代码里恰好有一个 `</script>`，浏览器把它当成正文容器的结束，后面的内容全被吞掉——首页正常、带代码块的正文页整页空白。
2. **修好转义后又白屏一次。** 代码块是服务端渲染的，编辑器预览会在客户端把同一内容再渲染一次。两次渲染各写一套转义规则：客户端那份漏了反斜杠，而反斜杠在模板字符串 / 内联脚本等上下文里会开启转义序列。
3. **粘贴卡住。** 从别的站点粘贴带样式的代码，样式里有外链资源；资源被墙，浏览器一直等。清洗时还必须保住换行与缩进，否则代码没法读。
4. **复制带标签。** 复制按钮复用渲染后的内容，拿到的是带 `tok-*` 高亮标签的 HTML。
5. **长代码撑破页面。** 超过一定行数的代码块要折叠，阈值由屏幕高度定出，默认超过两屏的部分收起。

## 结论一：转义在拼接之前，且满足不变量

转义必须发生在把 `token.text` 拼进 `<span …>` 模板**之前**，不是之后。写成式子：

```
countEscapedAngleBrackets(render(tokenize(code))) === countAngleBrackets(code)
```

即输出里被转义的尖括号数量等于输入里的尖括号数量，**不新增、不减少**。`escapeInvariant` 把这条式子做成函数，`renderAudit` 进一步确认输出里除渲染器结构标签外的尖括号为 0（`strayRawAngles === 0`）。

| 时机 | 结果 |
| --- | --- |
| 拼接前转义（实现） | `</script>` → `&lt;/script&gt;`，正文容器不被提前闭合，相对误差 0 |
| 拼接后再转义 | 结构标签一起被转义，页面显示标签文本而不是渲染；已转义内容再转一次会变成 `&amp;lt;`，不可逆 |
| 只在客户端转义 | 服务端这遍照样原样拼接，照样白屏——这是题面的反例 |

语料包括 `"</script><div>"`、`</pre></code></body></html>`、`<img onerror=…>`、`a < b && c > d`、模板字符串、注释等；每条的输入/输出尖括号数与相对误差都写进 [`conclusions.json`](./conclusions.json)，实测最大相对误差 **0**。

转义范围的取舍：**全部转义**（`& < > " ' \` 六个字符）是选定策略——安全，代价是不会去分析“这个尖括号是否处在字符串里”，个别语法高亮片段可能因此少一点色彩；**按需转义**（只处理判定为危险的上下文）更灵活但依赖分词器对语法的完整覆盖，容易漏。代码块的首要指标是不白屏，且分词器本身也可能被畸形代码骗过，所以选全量转义。

## 结论二：两端共用一份转义实现，渲染两次输出相同

`highlight/src/escape.mjs` 是唯一的转义表与唯一实现。`render` 只从它导入 `escapeHtml`；`renderServer` 与 `renderClient` 是同一个函数引用，`codeblock` 直接 `export` 这两个引用，不另写一份。

- 反斜杠也进转义表（`\` → `&#92;`）：它在 HTML 文本里不特殊，但内容会被再次放进模板字符串 / 内联脚本等上下文，那里反斜杠是转义序列的起点。旧客户端漏掉它，就是两端输出不同的根因。
- `renderTwice(code)` 各跑一遍，断言 `first === second`；200 组混有反斜杠、引号、尖括号的随机语料 `server === client` 全部成立（失败数 0）。
- 校验维度是**同一段代码渲染两次给同样的输出**，不是“两套规则看起来一样”。

## 结论三：粘贴只留结构，缩进与换行逐字符保留

`fromPaste` 先连内容删掉 `script`/`style`，再按 [`rules.mjs`](../richtext/src/rules.mjs) 的标签白名单清洗；`style`/`class`/`id`/`on*` 属性（双引号、单引号、裸值三种写法）全剥，`href`/`src` 过协议校验。白名单保留 `pre`/`code`/`br`/`table` 等代码结构所需标签。

关键约束：**清洗只删标签和属性，不在文本节点上做 trim 或空白折叠**。保留缩进的规则由代码格式的重要性定出——缩进是代码语义的一部分，优先级高于压缩体积：

```
preserveIndent(source, cleaned) -> { same, textIdentical, before, after }
```

实现给出的样例：外层 `div` 带 `style="background:url(https://blocked.example/bg.png)"`、`pre`/`code` 带内联字体样式，清洗后外链资源与样式全部消失，`<pre><code>` 结构保留，6 个非空行的行首空白前缀逐一相同，前缀不一致行数 **0/6**，相对误差 0。

## 结论四：复制走纯文本、按行号剥离；折叠阈值由屏幕高度定出

- **复制**：`copyText` 直接从原始代码产出纯文本，`codePayload` 只返回 `{'text/plain': …}`，不提供 `text/html` 副本——代码块复用渲染结果会把 `tok-*` 标签一起带走。带行号时 `stripLineNumbers` 按行剥离行首的「数字 + 分隔符」，正文里的数字不被误伤，剥离后缩进逐字符保留。
- **折叠**：`visibleLines = floor(viewportHeight / lineHeight) * screens`，`screens` 默认 2。800px 视口、20px 行高 → 可见 80 行；300 行的代码收起 220 行，按整行切分，不会切断缩进块。屏幕更高或 `screens` 更大时阈值同步变大。

## 两条实现路径：复杂度 × 安全性

| 路径 | 必须实现的机制数（复杂度） | 注入语料上的泄漏数（安全性） |
| --- | --- | --- |
| **渲染前转义**（字符串拼接前逐 token 调 `escapeHtml`） | 1（一个纯函数覆盖服务端与客户端） | 0 |
| 文本节点插入（`createTextNode`/`appendChild`，由 `textContent` 语义兜底） | 4（元素创建、文本节点创建、挂载、服务端输出序列化/垫片） | 0 |

两项指标都取“越小越好”：两条路径泄漏数相同，渲染前转义只需一个纯函数即可同时覆盖服务端与客户端，复杂度显著更低，因此选它。`compareRenderStrategies` 用实测泄漏数做同样排序——一旦字符串路径出现泄漏，就自动改选文本节点路径。代价是渲染前转义要求调用方在拼接前自觉调用；`render` 把它收进唯一的拼接入口，调用方拿不到可拼未转义文本的出口。

三项硬指标（转义时机、两端规则、粘贴清洗）的误差全部按 0 实测，余量远大于「不超过两成」的要求；同一段代码渲染两次的输出逐字节相同（固定语料 + 500 组确定性随机语料）。

## API

```js
import { renderServer, renderClient, renderStable, paste, copy, fold } from './codeblock/src/codeblock.mjs';

renderServer(code, { keywords })  // -> { html, tokens, invariant, audit }
renderClient(code, { keywords })  // -> { html, serverHtml, identical }
renderStable(code, { keywords })  // -> { first, second, identical }
paste(html)                       // -> { html, indent: { same, textIdentical, before, after } }
copy(code, { lineNumbers })       // -> { 'text/plain': … }
fold(code, { viewportHeight, lineHeight, screens, expanded }) // -> { visibleLines, hidden, text, … }
```

`highlight` 另导出 `escapeHtml` / `unescapeHtml` / `escapeInvariant` / `renderAudit` / `copyText` / `collapseByViewport`，`richtext` 导出 `preserveIndent` / `indentProfile` / `externalResources`，`clipboard` 导出 `plainCopy` / `codePayload` / `stripLineNumbers`。
