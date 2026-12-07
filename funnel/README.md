# funnel

标签页路径漏斗。`node --test` 跑自检。

## 背景

把行为路径往前推一步：六成用户从标签页直接去了列表页，跳过勾选这一步，
等于筛选入口没起作用。

## 规则

路径用事件序列表示：`tabs` 为标签页、`list` 为列表页、`filter` 为勾选动作。

- `classify`：以首次进入标签页为起点，先发生勾选为 `used_filter`，先去列表页为 `skipped`，无后续为 `bounced`
- `funnelStats`：以进入标签页的会话为分母，给出 `skipRate` / `filterRate` / `bounceRate`
- `filterEntryEffective`：跳过率超过容忍线（默认 0.5，可注入）即判定筛选入口失效
