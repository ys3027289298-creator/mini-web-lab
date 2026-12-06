// 粘贴清洗的规则唯一来源：由“渲染层能展示哪些结构”定出。
// 代码块粘贴要“只留结构、剥掉样式”，所以白名单里保留换行与缩进所依赖的
// 元素（br、code、pre、table 等），不保留任何携带样式的属性。

export const ALLOWED_TAGS = Object.freeze([
  'p', 'br', 'b', 'i', 'a', 'ul', 'ol', 'li',
  'code', 'pre', 'blockquote', 'table', 'tbody', 'tr', 'td', 'th',
]);

// 属性白名单：只留表达内容必需的。style/class/id 会带来自带字体、行高、
// 外链背景图等副作用，一律去掉；src 还会被单独校验协议。
export const TAG_ATTRS = Object.freeze({
  a: ['href'],
  img: [], // 粘贴的代码块里不收图片，样式里的外链资源随标签一起去掉
});

// 内联样式/类名/标识：连同单引号写法一起剥。
export const STYLE_ATTR_RE = /\s(style|class|id)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;

// 事件属性：双引号、单引号、裸值三种写法都要处理。
export const EVENT_ATTR_RE = /\son\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
