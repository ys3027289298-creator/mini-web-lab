# i18n

整句模板 + CLDR 复数查表 + 回退链 + 串长溢出告警。`node --test` 跑自检，
`node bench/bench.mjs` 跑两种方案的体积/耗时对比。

## 1. 整句模板，语序由翻译决定

不再「取『共』+ 数字 +『条』」拼字符串。每个键存一整句，占位符写在句中，
词序完全由各语言的译文决定：

```js
dict = {
  zh: { total: '共 {count} 条' },
  en: { total: '{count, plural, one {# item} other {# items}}' },
};
i18n.t('en', 'total', { count: 5 }); // '5 items'
i18n.t('zh', 'total', { count: 5 }); // '共 5 条'
```

支持普通占位 `{name}`、`plural`、`select`，且可嵌套。模板解析成 AST，
复数/选择分支存成**有序数组**而非对象，所以渲染只依赖 AST，与对象键的遍历
顺序无关——同一份文案渲染两次必然得到同一字符串（见测试「渲染稳定性」）。

## 2. 复数规则按语言查表（CLDR），不写死「>1 就复数」

`pluralCategory(lang, n)` 按下表查类别。某语言要准备的文案套数 = 它的类别数，
由 `pluralCategoryCount(lang)` 给出：

| 语言 | 类别（套数） | 规则要点 |
|---|---|---|
| zh / ja / ko | other（1） | 不分复数，只备 1 套 |
| en / de / nl / it / es | one, other（2） | `n===1` 用 one |
| fr | one, other（2） | 0 和 1 都归 one |
| ru / uk | one, few, many（3） | 末位 1 且非 11→one；末位 2–4 且非 12–14→few；余 many |
| pl | one, few, many（3） | `n===1`→one；末位 2–4 且非 12–14→few；余 many |
| ar | zero/one/two/few/many/other（6） | 0、1、2 独立档，3–10→few，11–99→many |

小数（非整数）统一落 `other`；未知语言回退默认规则（en 的 one/other），不抛错。
旧的 `i18n.plural(lang, n, forms)` 接口保留，内部改为查这张表。

## 3. 回退链

`fallbackChain(lang)` 默认 `当前语言 → 去区域语言 → 默认语言`，去重保序：

```
zh-TW → ['zh-TW', 'zh', 'en']
```

可用 `chains: { de: ['en', 'zh'] }` 自定义。`tInfo()` 会标明本次是否回退、
最终命中哪个语言。取舍：链越长命中率越高，但回退文案串长变化越大、越容易溢出。

## 4. 宽度告警阈值

回退溢出比定义为 **回退语言平均串长 ÷ 当前语言平均串长**（`fallbackOverflow(lang)`）。
比值 > 阈值即告警，默认阈值 **1.30**。当前语言完全没有词条时按 `Infinity` 处理
（没有为它预留任何宽度，回退必截断）。

阈值取 1.30 的实测依据（8 条常见 UI 短句，见下「实测数据」）：德语相对英文
平均 1.29×、法语 1.32×，都落在 1.3 一线；中文只有英文的 0.29×。因此**固定宽度
要按最长的语言预留**，`widthReport().reserveRatio` 直接给出该倍数（本例 1.315）。
回退渲染一旦触发溢出，会通过 `onWarning` 回调上报。

实测平均串长（字符，英文为基准 1.00）：

| 语言 | 平均串长 | 相对英文 |
|---|---|---|
| en | 11.13 | 1.00 |
| de | 14.38 | 1.29 |
| fr | 14.63 | 1.32（告警） |
| ru | 14.13 | 1.27 |
| zh | 3.25 | 0.29 |

## 5. 两种方案对比（`node bench/bench.mjs`）

- **A runtime 运行期查表**：首屏带词典 + 解释器，AST 懒解析并缓存。
- **C precompiled 构建期内联**：构建期把每条消息编成函数，首屏只带函数表 +
  复数表，无解析器。另含折中项 **B lazy**（首次渲染才编译，无法接构建期时用）。

6 语言 × 120 键 = 720 条消息的实测（数值随机器波动，量级稳定）：

| 指标 | A runtime | B lazy | C precompiled |
|---|---|---|---|
| 首屏体积 | **62.9 KB（最小）** | 62.9 KB | 242 KB（3.84×） |
| 稳态渲染 p50 | 280 ns/次 | 582 ns/次 | **203 ns/次（最快，0.73×）** |
| 冷启一次性成本 | 146 µs | 38 µs | **2.7 µs** |
| 输出一致性 | — | 720 条全部相同 ✓ | 同 A |

**选型**：按首屏体积选 A；同屏渲染密集、词典/语言数量大时 C 的渲染与冷启占优；
词典小或按需懒加载用 A 更划算（解析缓存后差距收窄）；B 仅在无法接入构建期时折中。
三方案对同一组输入输出逐条一致，切换不改变文案。

## API

```js
const i18n = createI18n({
  dict, fallback = 'en', chains = {},
  strategy = 'runtime',        // 'runtime' | 'compiled'
  widthThreshold = 1.3,
  onWarning, missing,
});
i18n.t(lang, key, vars);        // 渲染文本
i18n.tInfo(lang, key, vars);    // { text, locale, fellBack }
i18n.fallbackChain(lang);       // 回退链
i18n.fallbackOverflow(lang);    // { ratio, threshold, alert }
i18n.widthReport();             // 各语言平均串长、膨胀比、最长语言、预留倍数
i18n.compile(lang, key);        // 取编译后的渲染函数
pluralCategory(lang, n);        // 复数类别
pluralCategories(lang);         // 类别数组
pluralCategoryCount(lang);      // 类别数 = 文案套数
```
