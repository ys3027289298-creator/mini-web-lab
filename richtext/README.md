# richtext

富文本：粘贴清洗、格式白名单、外链资源识别、链接校验、纯文本转换。`node --test` 跑自检。

粘贴带样式的代码时只留结构：规则在 `src/rules.mjs`（唯一来源），前端粘贴与服务端入库走同一个 `sanitize`。

- 标签白名单保留 `pre` / `code` / `br` / `table` 等代码结构所需元素；
- `style` / `class` / `id` / `on*` 属性（双引号、单引号、裸值三种写法）全剥，`href` / `src` 另过协议校验；
- `script` / `style` 块连内容删除，样式里的外链资源随之消失（`externalResources` 只用于审计，不作保留依据）；
- **清洗只删标签与属性，不碰文本节点**：换行与缩进逐字符保留。缩进是代码语义的一部分，这个约束优先于压缩体积。`preserveIndent` / `indentProfile` 用来核算保真度（只看文本节点，`a < b` 这类比较符号不会被当成标签吞掉）。

自检在 `test/richtext.test.mjs` 与 `test/paste-code.test.mjs`。
