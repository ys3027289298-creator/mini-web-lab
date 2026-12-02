# clipboard

复制按钮的完整修复与对照实验。纯 ESM、零依赖，Node 18+ 直接跑自检与报告；同一套函数也能在浏览器里用注入的 `navigator.clipboard` / `document` 运行。

```bash
npm test                                  # 全仓自检（clipboard 56 个用例，全仓 313 个）
node clipboard/bench/clipboard-compare.mjs # 三结论校准 + 双实现对照报告，退出码 0
```

## 这次修的三个问题

1. 点击没反应、换浏览器又好了：旧接线在点击后先发请求，在请求回调里才调异步剪贴板接口。`navigator.clipboard` 的写入要求处在用户手势的同步链路里，网络回调是宏任务，那时手势已经失效，调用被拒或静默失败。
2. 复制富文本粘到别处格式全乱：只写一种格式时，浏览器会把页面样式一起带进 `text/html`。要同时给 `text/plain` 和 `text/html`，让粘贴目标按自己支持的类型选；纯文本那份必给。
3. 受管制环境写入被静默拒绝、不抛异常，旧代码看到没报错就弹「已复制」。改成写完再读一次比对，判据是 `写入成功当且仅当读回内容 === 写入内容`；对不上就报失败并走降级。

## 三个结论（报告里的三个数字）

| 结论 | 数值 | 判据 |
| --- | --- | --- |
| 写入时机 | 深度 0 个微任务（契约上限 `MAX_GESTURE_MICROTASK_DEPTH = 1`） | `clipboard.write` 在点击处理的同步前缀里发起；「先请求、回调里写」跨过宏任务，手势闸门拒绝（报告反例 `reason=write_rejected`） |
| 提供格式 | 2 种 MIME：`text/plain` + `text/html` | `text/plain` 必给（只给 html 时由 `htmlToText` 提取）；`text/html` 仅在有富文本且目标类型表允许时加入 |
| 成功判定 | 读回相等判据 = 1（主赛场成功率 100%） | `verifyWrite` 读 `readText()` 与写入的 plain 严格相等；静默拒绝剖面实测判为 `readback_mismatch` |

容差口径沿用题目「误差不超过两成」：格式参考值 2 的 ±20% 整数带是 `[2, 2]`；成功率参考 100% 的容差带是 `[80%, 100%]`，实测 100%；时机是不等式判据 `深度 ≤ 1`，实测 0。

同一段固定富文本（`CANONICAL_CONTENT`）复制两次，两次结果的 `stableSignature`（FNV-1a + 规范化 JSON，不含时间/随机数）一致；报告跨进程跑两遍，`determinism` / `rank` / `choice` 行逐字相同。

## 两种实现对照与选择

报告用确定性替身把两种实现放在同一组固定场景里各回放 6 次（`clipboard/src/scenario.mjs`），按 `successRate` 降序、`sideEffectScore` 升序排序：

```text
rank=1 key=async-clipboard        successRate=1.00 sideEffectScore=0
rank=2 key=selection-execCommand  successRate=1.00 sideEffectScore=36
choice=async-clipboard
```

现代接口（`copyWithModern`）干净：不建 DOM、不改选区，副作用为 0；代价是受权限与手势限制，且需要 `ClipboardItem`。选中降级（`copyWithSelection`）兼容老浏览器和管制环境，但每次要挂临时隐藏元素（`position:fixed; left:-9999px; opacity:0`，某些环境会闪一下，计闪烁风险 2 分）并临时替换用户选区（计 3 分），加上建元素 1 分，单次副作用分 6，用完恢复选区、移除元素。

环境能力矩阵（每种剖面 × 每种实现，oracle 是独立读回的剪贴板实况）：

| 剖面 | 现代接口 | 选中降级 |
| --- | --- | --- |
| standard-chrome | 成功，读回核实 | 成功，读回核实，副作用 6 |
| silent-restricted（异步静默拒绝） | 失败 `readback_mismatch`（读回抓出） | 成功（execCommand 仍写入） |
| permission-denied（write/read 抛错） | 失败 `write_rejected` | exec 成功；异步读被拒时以 exec 返回值为准 |
| legacy-no-async（无 Clipboard API） | 失败 `no_clipboard_api` | 成功 |
| locked-down（两路都被管制） | 失败 `readback_mismatch` | 失败 `exec_failed`，如实报错 |

生产入口 `copyOnce(env, content)` 的策略是 `auto`：现代接口优先并强制读回确认；现代接口缺失、写入被拒或读回对不上时，自动用选中降级救一次；两路都失败才返回 `ok:false`。点击接线用 `createCopyClickHandler`：处理器第一时间发起写入，上报请求在写调用之后才 dispatch，复制 settle 后才回调弹提示。

## 浏览器里怎么接

```js
import { createCopyClickHandler } from './clipboard/src/clipboard.mjs';

const rich = {
  html: '<h2>发布说明</h2><p>本次更新 <b>复制</b> 链路。</p>',
  text: '发布说明\n本次更新 复制 链路。', // 不给也行，模块会从 html 提取
};

const { handleClick } = createCopyClickHandler({
  env: { clipboard: navigator.clipboard, doc: document }, // Blob/ClipboardItem/getSelection 用浏览器全局
  reportRequest: (meta) => fetch('/api/copy-events', { method: 'POST', body: JSON.stringify(meta) }), // 之后发
  onResult: (r) => {
    toast(r.ok ? '已复制' : `复制失败：${r.reason}，请手动选择文本复制`);
  },
});

button.addEventListener('click', (event) => handleClick(event, rich));
```

要点：`handleClick` 是 async 函数，但 `navigator.clipboard.write` 的调用发生在它的同步前缀里（深度 0），所以仍在用户手势链路内；`reportRequest` 不要 `await` 在写剪贴板之前。

只想要底层零件时：

```js
import { buildClipboardPayload, verifyWrite, copyWithModern, copyWithSelection } from './clipboard/src/clipboard.mjs';

const payload = buildClipboardPayload({ html, text, targetTypes: ['text/plain', 'text/html'] });
// { 'text/plain': '...', 'text/html': '...' }；targetTypes 传目标应用支持的类型集合

const result = await copyWithModern({ clipboard: navigator.clipboard }, { html, text });
// result.ok 已经是“写后读回相等”的结论；result.reason: verified | readback_mismatch | write_rejected | no_clipboard_api | read_threw
```

## 导出清单（`clipboard/src/clipboard.mjs`）

- 旧函数行为不变：`canWrite`、`fallbackCopy(doc, text)`、`payload({html,text})`、`sanitizePasted(html)`、`truncate(text, max=10000)`。
- 格式：`MIME_PLAIN`、`MIME_HTML`、`MAX_GESTURE_MICROTASK_DEPTH`、`htmlToText`、`normalizeTargetTypes`、`buildClipboardPayload`、`selectFormats`、`createClipboardItem`。
- 判定：`readbackMatches`、`readPlainText`、`readItemType`、`verifyWrite`。
- 实现与接线：`writePayload`、`copyWithModern`、`copyWithSelection`、`scoreSideEffects`、`copyOnce`、`createCopyClickHandler`、`stableSignature`。
- 对照实验层（`clipboard/src/scenario.mjs`）：固定内容 `CANONICAL_CONTENT`、环境剖面 `ENV_PROFILES`、替身 `createEnvironment`、`runTimingComparison`、`runStrategyWorkload`、`rankRuns`、`runsAreDeterministic`、`copySameContentTwice`、`runEnvironmentMatrix`、`buildThreeConclusions`。
- 报告入口：`clipboard/bench/clipboard-compare.mjs`。

## 两次运行一致性的验收命令

```bash
diff <(node clipboard/bench/clipboard-compare.mjs | grep 'determinism') \
     <(node clipboard/bench/clipboard-compare.mjs | grep 'determinism') \
  && echo '两次复制结果一致'
```

没有差异输出、打印「两次复制结果一致」即通过。报告末尾打印 `全部断言通过 ✔` 且进程退出码为 0。

## 边界与取舍

- 复制富文本保留格式但可能夹带页面样式；复制纯文本干净但丢格式。默认两种都给，由粘贴目标选；只要纯文本的目标（或用户选了「纯文本复制」）传 `targetTypes: ['text/plain']`。
- `sanitizePasted` 用于清洗从网页粘进来的内容（剥 script、内联事件、style），与写入载荷是两条链路，不要混。
- `document.execCommand('copy')` 已废弃：它需要临时隐藏元素、会改选区、个别环境会闪，只作为降级；旧的 `fallbackCopy(doc, text)` 保留给既有自检和最简单的同步调用。
- 读回本身在极少数环境需要 `clipboard-read` 权限；读接口不可用时现代链路返回 `read_threw`/`no_read_text`（不假装成功），`copyOnce` 会落到同步降级。
