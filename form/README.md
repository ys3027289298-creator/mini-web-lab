# form

表单状态机：失焦校验、touched 后输入重校验、省市区联动清空（区分用户输入 / 程序写入）、
条件字段显隐、按陈旧比值 `r = Δt / TTL` 决定税号保留或清空、脏值收集、提交节流。

```bash
node --test          # 跑全部模块自检（含 form/test/）
node form/test/form-scenario.test.mjs   # 只跑本题场景用例
```

- `src/form.mjs`：通用 `createForm(initial, schema, options)` 与题目场景工厂
  `createRegionInvoiceForm(options)`；设计结论（联动清空规则 / 校验触发条件 /
  保留阈值 / 两种实现的文件计数对照）见 [DESIGN.md](./DESIGN.md)。
- `test/form.test.mjs`：引擎基础用例（原有）。
- `test/form-scenario.test.mjs`：省市区联动、开票税号显隐与保留阈值、确定性用例。

最小用法：

```js
import { createRegionInvoiceForm } from './src/form.mjs';

const f = createRegionInvoiceForm(); // 可传 { clock, taxIdTtlMs, retentionThreshold }
f.selectProvince('广东省');           // 用户 change：联动程序清空市、区，不报必填
f.selectCity('深圳市');
f.selectDistrict('南山区');
f.blurField('district');              // 失焦才首次校验
f.toggleInvoice(true);                // 勾选开票 → 税号激活
f.editTaxId('91440300MA5D8X2K3B');
f.toggleInvoice(false);               // 取消勾选：税号隐藏、不报错、值保留
f.toggleInvoice(true);                // 重新勾选：r=Δt/TTL < 1 保留，r>=1 清空
await f.submit(async (v) => v);
```
