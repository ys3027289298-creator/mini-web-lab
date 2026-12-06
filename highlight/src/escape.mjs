
// HTML 转义的唯一实现：服务端渲染与客户端重渲染都从这里导入。
//
// 为什么是唯一一份：代码块先在服务端渲染一次（拼进 HTML 交给浏览器），
// 编辑器的预览又会在客户端把同一份内容再渲染一次。两边只要各写一份转义，
// 规则就会漂移——历史版本里客户端那份漏了反斜杠，反斜杠在模板字符串、
// 内联脚本等上下文里会开启转义序列，于是同一段代码两次渲染输出不同。
// 统一到这一份之后，两端调用同一个纯函数，输出逐字节一致。

export const HTML_ESCAPES = Object.freeze({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
  // 反斜杠在 HTML 文本里本身没有特殊含义，但代码块会被再次放进
  // 模板字符串 / 内联脚本等上下文里解析，反斜杠在那里是转义序列的起点。
  // 一并转成实体，让“再渲染一次”无论落在哪种上下文都只看到字面反斜杠。
  '\\': '&#92;',
});

const ESCAPE_RE = /[&<>"'\\]/g;

// 渲染前转义：单个正则一次扫描，不新增、不减少任何尖括号字符。
export function escapeHtml(text) {
  return String(text ?? '').replace(ESCAPE_RE, (ch) => HTML_ESCAPES[ch]);
}

const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', '#39': "'", '#92': '\\',
};

// 逆运算只用于校验与粘贴内容解码；未知实体原样保留。
export function unescapeHtml(text) {
  return String(text ?? '').replace(
    /&(#[xX][0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos|nbsp|#39|#92);/g,
    (m, body) => {
      if (body[0] === '#') {
        const n = body[1] === 'x' || body[1] === 'X'
          ? parseInt(body.slice(2), 16)
          : parseInt(body.slice(1), 10);
        return Number.isFinite(n) ? String.fromCodePoint(n) : m;
      }
      return NAMED[body] ?? m;
    },
  );
}

// ---- 题面不变量的可核算形式 ---------------------------------------------
//
// 式子：渲染输出里被转义的尖括号数量 == 输入里尖括号的数量。
// 这里把“尖括号”限定为内容正文里的字面 < 与 >；输出里只数 &lt; / &gt;，
// 因为输出中其余的 < > 都是渲染器自己加的结构标签（<span>、<pre> 等），
// 不属于被转义的内容。

export function countAngleBrackets(text) {
  let n = 0;
  for (const ch of String(text ?? '')) if (ch === '<' || ch === '>') n += 1;
  return n;
}

export function countEscapedAngleBrackets(html) {
  const found = String(html ?? '').match(/&lt;|&gt;/g);
  return found ? found.length : 0;
}

/** 校验一次渲染是否满足“输出转义尖括号数 = 输入尖括号数”。 */
export function escapeInvariant(source, rendered) {
  const inputAngles = countAngleBrackets(source);
  const outputAngles = countEscapedAngleBrackets(rendered);
  const delta = outputAngles - inputAngles;
  // 输入没有尖括号时，差值必须为 0；不能用 0 做分母。
  const relativeError = inputAngles === 0 ? (delta === 0 ? 0 : Infinity) : Math.abs(delta) / inputAngles;
  return { inputAngles, outputAngles, delta, relativeError, ok: delta === 0 };
}

/** 输出中未被转义的尖括号总数，应全部来自渲染器结构标签。 */
export function countRawAngleBrackets(html) {
  const found = String(html ?? '').match(/[<>]/g);
  return found ? found.length : 0;
}

/** 结构标签尖括号数：内容尖括号一律不得以裸形式出现在输出里。 */
export function renderAudit(source, rendered, wrapperAngles = 0) {
  const raw = countRawAngleBrackets(rendered);
  const stray = raw - wrapperAngles;
  return {
    ...escapeInvariant(source, rendered),
    rawAngles: raw,
    wrapperAngles,
    strayRawAngles: stray,
    clean: stray === 0,
  };
}

// ---- 两条实现路径的复杂度 / 安全性核算 -----------------------------------
//
// 路径 A：渲染前转义（字符串拼接前逐 token 调 escapeHtml）。
// 路径 B：不拼字符串，改用文本节点插入（createElement/createTextNode/appendChild），
//        由 DOM 的 textContent 语义负责不解释标签。
//
// 复杂度用“必须实现的机制数”计：纯字符串路径 1 项（转义函数）；
// 文本节点路径 4 项（元素创建、文本节点创建、挂载、以及输出序列化/服务端 DOM 垫片）。
// 安全性用注入语料上的“内容尖括号泄漏数”计，两者都应为 0。

export const RENDER_STRATEGIES = Object.freeze(['escape-before-concat', 'text-node-insertion']);

export function compareRenderStrategies({ leakCounts = { 'escape-before-concat': 0, 'text-node-insertion': 0 } } = {}) {
  const scores = {
    'escape-before-concat': { complexity: 1, safetyLeaks: leakCounts['escape-before-concat'] ?? 0 },
    'text-node-insertion': { complexity: 4, safetyLeaks: leakCounts['text-node-insertion'] ?? 0 },
  };
  // 两项指标都取“越小越好”。先比安全性（泄漏数），再比实现复杂度。
  const chosen = RENDER_STRATEGIES
    .slice()
    .sort((a, b) => scores[a].safetyLeaks - scores[b].safetyLeaks || scores[a].complexity - scores[b].complexity)[0];
  return {
    scores,
    chosen,
    reason: chosen === 'escape-before-concat'
      ? '两个路径泄漏数相同，字符串路径只需一个纯函数即可同时覆盖服务端与客户端，复杂度更低'
      : '字符串路径在注入语料上有泄漏，文本节点路径更安全',
  };
}
