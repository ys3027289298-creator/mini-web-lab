# tokenlint

设计 token 分层治理。解决走查现场的问题：按钮圆角写死 `4px`，设计稿 token 是 `6px`——
组件应消费 token 而不是写死值，且只允许拿到组件级 token。

`node --test` 跑自检。

## 三个关键数

1. **token 层级 = 3**：`base`（基础层，字面量，如 `radius-6: 6px`）→ `semantic`（语义层，
   如「圆角中等」`radius-medium`）→ `component`（组件层，如「按钮圆角」`button-radius`）。
   解析链即一份映射：组件 token 指向语义 token、语义 token 指向基础 token；链长由层级数定出，
   `MAX_CHAIN_DEPTH = 3`，跨层越级（component 直指 base）报 `INVALID_LAYER_REF`，
   语义/组件层写死字面量报 `BAD_TERMINAL`。
2. **消费限制规则**：业务只能消费 component 层 token。semantic、base 只在内部解析，
   业务直接引用报 `FORBIDDEN_LAYER`；该写 token 的属性写了字面量报 `HARDCODED_VALUE`。
3. **逃生舱比例上限 = 5%，误差不超过两成**：有效判定线 `5% × (1 + 20%) = 6%`。
   突破必须显式声明 `@tokenlint-escape reason="原因"`，缺 reason 报 `HATCH_WITHOUT_REASON`；
   逃生舱计入统计，占比超线说明设计系统覆盖不足，应补 component token 而不是放任绕过。

## 取舍

- 限制严：业务改不动样式，特殊需求（如营销页节日主题）走逃生舱，或提工单补 token。
- 限制松：业务拿基础值绕过语义层，设计系统的语义失效、一致性崩掉。
- 逃生舱是这条权衡的显式出口：允许破例但留痕、可统计，比例即设计系统覆盖度的体检指标。

## 用法

```js
import { createRegistry, resolveChain, lintFiles, escapeHatchBudget } from './src/tokenlint.mjs';

const registry = createRegistry({
  base: { 'radius-6': '6px' },
  semantic: { 'radius-medium': 'var(--radius-6)' },
  component: { 'button-radius': 'var(--radius-medium)' },
});

// 内部解析：组件 token 一路解到基础值 6px
resolveChain(registry, 'button-radius').value; // '6px'

// 业务侧走查：只允许 var(--button-radius)
const report = lintFiles(registry, [
  { file: 'button.css', source: '.btn { border-radius: 4px; }\n' },
], { mapping: { 'border-radius': 'button-radius' } });
report.violations; // HARDCODED_VALUE，并给出 expectedToken 与解析值 6px

// 逃生舱预算
escapeHatchBudget(report); // { ratio, limit: 0.06, withinBudget, advice }
```

确定性：文件按名排序、违规按 `文件/行/规则码` 排序，同一份用法扫两次得到同一份越界清单。
