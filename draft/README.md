# draft

表单草稿的本地持久化，解决「附件 base64 撑爆 localStorage 配额、写入抛异常静默失败、刷新丢稿」。

`node --test` 跑自检。

## 三个核心决策

### 1. 存储分层

- **文本 → localStorage（同步 KV）**：只存文本和附件 id 占位，单条保持在 KB 级。
- **附件 → IndexedDB（结构化克隆直存 Blob/File）**：不再 base64，不再和文本挤同一条记录。
- `splitDraft` / `reassembleDraft` 负责拆分与按 id 对齐；附件没存完就被关掉时，
  文本仍在本地，`restore()` 通过 `missingAttachments` 报告缺失的附件 id。

### 2. 保存时机

- 文本在输入时**防抖增量写**（默认 400ms，`debounceMs` 可调）。
- 附件单独异步存，不与卸载钩子耦合——IndexedDB 是异步的，`pagehide` 不保证等它完成。
- `bindUnload()` 在 `pagehide`/`beforeunload` 里只做一件同步的事：`flushText()`。
  即使页面被强杀，最近一次防抖窗口外的文本已经落盘。
- 所有写入失败收敛到 `onError` 回调和 `lastError`，不再向全局抛异常静默丢稿；
  配额报错会先淘汰最旧一条再重试一次。

### 3. 清理条数上界

`maxDraftCount = floor(配额 / 单条文本大小 / 2)`。默认 5MiB 配额、20KiB/条 →
128 条（题述十进制口径 5000KB/20KB/2 = 125，误差在两成内）。除以二是给浏览器本身
和其他站点留余量。淘汰按「最近 N 条」滚动，被淘汰草稿的附件一并从 IndexedDB 删除；
预算是全局的，不同表单的草稿共用上界。

## 多标签页

草稿键为 `draft:<formId>:<tabId>`，两个标签页编辑同一表单各写各的键，后写不覆盖先写。
`restore()` 按时间戳取同表单最新一条（同时间戳本标签页优先），并通过 `fromOtherTab`
告知来源。

## 浏览器里接线

```js
import {
  createDraftManager, createLocalStorageKV, createIDBAttachmentStore,
} from './draft/src/draft.mjs';

const draft = createDraftManager({
  formId: 'expense-report',
  kv: createLocalStorageKV(),
  attachments: createIDBAttachmentStore(),
  attachmentFields: ['receipts'], // 不声明则自动识别 Blob / Blob 数组
});
draft.bindAutoSave(form);          // 接 createForm 的 subscribe
draft.bindUnload(globalThis);      // 卸载时同步刷文本

const restored = await draft.restore();
if (restored) {
  // restored.values：拼好的表单数据；restored.missingAttachments：没存完的附件
}
```

Node 自检用 `createMemoryKV` / `createMemoryAttachmentStore` 两个内存适配器，
其中内存 KV 按 UTF-16 码元计费，行为对齐真实 localStorage 配额。
