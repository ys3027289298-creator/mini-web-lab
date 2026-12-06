
// 技术博客代码块的渲染管线：把几处修复串成一条可审计的链路。
//
// 这里不重复实现任何规则，全部从各自的模块导入：
//   - 转义与渲染：highlight/src/highlight.mjs（内部唯一实现 escape.mjs）
//   - 粘贴清洗：richtext/src/richtext.mjs（规则在 richtext/src/rules.mjs）
//   - 纯文本复制：clipboard/src/clipboard.mjs
//
// 服务端渲染与客户端重渲染调用的是同一个 render 函数引用，
// 因此“同一段代码渲染两次给同样的输出”不是靠两套规则对齐出来的。

import {
  tokenize,
  render,
  renderServer as highlightRenderServer,
  renderClient as highlightRenderClient,
  renderTwice,
  escapeInvariant,
  renderAudit,
  copyText,
  collapseByViewport,
} from '../../highlight/src/highlight.mjs';
import { fromPaste, preserveIndent } from '../../richtext/src/richtext.mjs';
import { codePayload } from '../../clipboard/src/clipboard.mjs';

export const SERVER_RENDER = highlightRenderServer;
export const CLIENT_RENDER = highlightRenderClient;

// 一次服务端渲染，附转义不变量与结构审计结果。
export function renderServer(code, opts = {}) {
  const tokens = tokenize(code, opts);
  const html = render(tokens, opts);
  const wrapperAngles = tokens.length * 4; // 每个 token 的 <span …></span>
  return {
    html,
    tokens,
    invariant: escapeInvariant(code, html),
    audit: renderAudit(code, html, wrapperAngles),
  };
}

// 客户端编辑器的重渲染：先拿到服务端结果，再独立跑一遍客户端渲染，
// 断言逐字节一致。两端是同一个 render 函数引用。
export function renderClient(code, opts = {}) {
  const server = renderServer(code, opts);
  const clientHtml = highlightRenderClient(tokenize(code, opts), opts);
  return { html: clientHtml, serverHtml: server.html, identical: clientHtml === server.html };
}

// 同一段代码渲染两次：服务端一次、客户端一次，输出必须相同。
export function renderStable(code, opts = {}) {
  return renderTwice(code, opts);
}

// 粘贴：样式剥掉、结构保留、文本原样（换行与缩进不动）。
export function paste(html, opts = {}) {
  const cleaned = fromPaste(html, opts);
  return { html: cleaned, indent: preserveIndent(html, cleaned) };
}

// 复制：纯文本载荷，来源是原始代码；不复用渲染结果。
export function copy(code, { lineNumbers = false } = {}) {
  return codePayload(copyText(code, { lineNumbers }), { lineNumbers: false });
}

// 折叠：阈值由屏幕高度与行高算出，默认两屏。
export function fold(code, opts = {}) {
  return collapseByViewport(code, opts);
}
