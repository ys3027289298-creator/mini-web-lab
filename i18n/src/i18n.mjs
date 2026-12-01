// 国际化：整句模板（语序由翻译决定）、CLDR 复数查表、回退链、串长溢出告警
// 渲染只依赖 AST 与固定顺序的分支数组，与对象键遍历顺序无关，结果稳定可复现

// ===== 复数规则：按语言查 CLDR 表，不写死「大于一就用复数」=====
// cats 即该语言需要准备的复数形式套数；pick 把整数 n 映射到类别
const SLAVIC = (n) => {
  const a = n % 10, b = n % 100;
  if (a === 1 && b !== 11) return 'one';
  if (a >= 2 && a <= 4 && (b < 12 || b > 14)) return 'few';
  return 'many';
};
const ONE_OTHER = (n) => (n === 1 ? 'one' : 'other');

const PLURAL_RULES = {
  zh: { cats: ['other'], pick: () => 'other' },
  ja: { cats: ['other'], pick: () => 'other' },
  ko: { cats: ['other'], pick: () => 'other' },
  en: { cats: ['one', 'other'], pick: ONE_OTHER },
  de: { cats: ['one', 'other'], pick: ONE_OTHER },
  nl: { cats: ['one', 'other'], pick: ONE_OTHER },
  it: { cats: ['one', 'other'], pick: ONE_OTHER },
  es: { cats: ['one', 'other'], pick: ONE_OTHER },
  // 法语 0 也归 one：0 article
  fr: { cats: ['one', 'other'], pick: (n) => (n === 0 || n === 1 ? 'one' : 'other') },
  ru: { cats: ['one', 'few', 'many'], pick: SLAVIC },
  uk: { cats: ['one', 'few', 'many'], pick: SLAVIC },
  pl: {
    cats: ['one', 'few', 'many'],
    pick: (n) => {
      if (n === 1) return 'one';
      const a = n % 10, b = n % 100;
      if (a >= 2 && a <= 4 && (b < 12 || b > 14)) return 'few';
      return 'many';
    },
  },
  // 阿拉伯语六档：zero/one/two/few/many/other
  ar: {
    cats: ['zero', 'one', 'two', 'few', 'many', 'other'],
    pick: (n) => {
      if (n === 0) return 'zero';
      if (n === 1) return 'one';
      if (n === 2) return 'two';
      const b = n % 100;
      if (b >= 3 && b <= 10) return 'few';
      if (b >= 11 && b <= 99) return 'many';
      return 'other';
    },
  },
};
const DEFAULT_RULE = PLURAL_RULES.en;

// 取复数类别；非整数（小数/缺失/NaN）一律 other
export function pluralCategory(lang, n) {
  const rule = PLURAL_RULES[lang] ?? DEFAULT_RULE;
  return Number.isInteger(n) ? rule.pick(n) : 'other';
}

// 该语言必须准备的复数文案套数 = 类别数
export function pluralCategories(lang) {
  return [...(PLURAL_RULES[lang] ?? DEFAULT_RULE).cats];
}
export function pluralCategoryCount(lang) {
  return (PLURAL_RULES[lang] ?? DEFAULT_RULE).cats.length;
}

// ===== 模板解析：整句 + 占位符，支持 plural/select 与嵌套，产出固定顺序 AST =====
const findClose = (src, open) => {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return i;
  }
  return -1;
};

// 按顶层逗号切分（忽略花括号内的逗号）
const splitTop = (s) => {
  const parts = [];
  let depth = 0, cur = '';
  for (const c of s) {
    if (c === '{') depth++;
    if (c === '}') depth--;
    if (c === ',' && depth === 0) { parts.push(cur); cur = ''; }
    else cur += c;
  }
  parts.push(cur);
  return parts.map((p) => p.trim());
};

// 解析 `one {...} few {...} other {...}` 分支序列，顺序保存在数组里
function parseBranches(s) {
  const branches = [];
  let i = 0;
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) i++;
    let kw = '';
    while (i < s.length && /[\w=]/.test(s[i])) kw += s[i++];
    while (i < s.length && /\s/.test(s[i])) i++;
    if (s[i] !== '{') throw new Error(`i18n: 分支 ${kw || '?'} 缺少花括号`);
    const end = findClose(s, i);
    if (end < 0) throw new Error('i18n: 花括号不配对');
    branches.push([kw, parseMessage(s.slice(i + 1, end))]);
    i = end + 1;
  }
  return branches;
}

function parseTag(body) {
  const parts = splitTop(body);
  if (parts.length === 1) return { t: 'arg', v: parts[0] };
  const [arg, kind, rest] = parts;
  if (kind === 'plural' || kind === 'select') {
    return { t: kind, arg, branches: parseBranches(rest) };
  }
  throw new Error(`i18n: 不支持的标签类型 ${kind}`);
}

export function parseMessage(src) {
  const ast = [];
  let lit = '', i = 0;
  const flush = () => { if (lit) { ast.push({ t: 'lit', v: lit }); lit = ''; } };
  while (i < src.length) {
    if (src[i] === '{') {
      const end = findClose(src, i);
      if (end < 0) { lit += src[i++]; continue; } // 不配对的 { 当字面量
      flush();
      ast.push(parseTag(src.slice(i + 1, end)));
      i = end + 1;
    } else if (src[i] === '#') {
      flush();
      ast.push({ t: 'hash' }); // plural 分支里的数字占位
      i++;
    } else {
      lit += src[i++];
    }
  }
  flush();
  return ast;
}

const pickBranch = (branches, keyword) => branches.find(([k]) => k === keyword);

// ===== AST 解释执行（运行期查表方案）=====
function render(ast, vars, lang, num) {
  let out = '';
  for (const node of ast) {
    if (node.t === 'lit') { out += node.v; continue; }
    if (node.t === 'hash') { out += num === undefined ? '#' : String(num); continue; }
    if (node.t === 'arg') {
      const v = vars[node.v];
      out += v === undefined ? `{${node.v}}` : String(v); // 缺变量保留占位
      continue;
    }
    if (node.t === 'select') {
      const key = vars[node.arg] === undefined || vars[node.arg] === null
        ? 'other' : String(vars[node.arg]);
      const b = pickBranch(node.branches, key) ?? pickBranch(node.branches, 'other');
      if (b) out += render(b[1], vars, lang, num);
      continue;
    }
    // plural：先匹配 =N 精确分支，再查语言复数表
    const n = Number(vars[node.arg]);
    const exact = Number.isFinite(n) ? pickBranch(node.branches, `=${n}`) : undefined;
    let branch = exact;
    if (!branch) {
      const cat = pluralCategory(lang, n);
      branch = pickBranch(node.branches, cat) ?? pickBranch(node.branches, 'other');
    }
    if (branch) out += render(branch[1], vars, lang, n);
  }
  return out;
}

// ===== 编译为函数（编译期内联方案，bench 对比用）=====
// hasNum 表示当前处于 plural 分支内，# 能取到当前数字
const compileBody = (ast, lang, hasNum = false) => ast.map((node) => {
  if (node.t === 'lit') return JSON.stringify(node.v);
  if (node.t === 'hash') return hasNum ? 'String(n)' : JSON.stringify('#');
  if (node.t === 'arg') {
    const k = JSON.stringify(node.v);
    return `(v[${k}]===undefined?${JSON.stringify(`{${node.v}}`)}:String(v[${k}]))`;
  }
  if (node.t === 'select') {
    // 缺参按 other，与解释执行口径一致
    const key = `((v[${JSON.stringify(node.arg)}]??null)==null?'other':String(v[${JSON.stringify(node.arg)}]))`;
    const map = '{' + node.branches.map(([kw, body]) =>
      `${JSON.stringify(kw)}:()=>${compileBody(body, lang, hasNum)}`).join(',') + '}';
    return `((${map})[${key}]??${map}['other'])()`;
  }
  const lines = node.branches.map(([kw, body]) =>
    kw.startsWith('=')
      ? `if(n===${kw.slice(1)})return ${compileBody(body, lang, true)};`
      : `if(c===${JSON.stringify(kw)})return ${compileBody(body, lang, true)};`);
  lines.push('return "";');
  return `((n)=>{const c=P(${JSON.stringify(lang)},n);${lines.join('')}})(Number(v[${JSON.stringify(node.arg)}]))`;
}).join('+') || '""';

export function compileMessage(src, lang) {
  // P 即复数类别查表函数，由调用方注入
  return new Function('P', `return (v)=>${compileBody(parseMessage(src), lang)}`)(pluralCategory);
}

// ===== 回退链：当前语言 → 去区域语言 → 默认语言，去重保序 =====
function buildChain(lang, fallback, chains) {
  if (!lang) return [fallback].filter(Boolean);
  const explicit = chains?.[lang];
  const seq = explicit ? [lang, ...explicit] : [lang, lang.split('-')[0], fallback];
  return [...new Set(seq.filter(Boolean))];
}

const avg = (vals) => vals.reduce((s, v) => s + String(v).length, 0) / vals.length;

// 默认告警阈值：德语等长词语言相对英文约 +30%，余量超过 1.30 即有截断风险
const DEFAULT_WIDTH_THRESHOLD = 1.3;

export function createI18n({
  dict = {},
  fallback = 'en',
  chains = {},
  strategy = 'runtime', // 'runtime' 解释 AST | 'compiled' 预编译函数
  widthThreshold = DEFAULT_WIDTH_THRESHOLD,
  onWarning,
  missing,
} = {}) {
  const astCache = new Map();
  const fnCache = new Map();
  const missingKeys = [];

  const getAst = (src) => {
    let ast = astCache.get(src);
    if (!ast) { ast = parseMessage(src); astCache.set(src, ast); }
    return ast;
  };

  const renderMessage = (lang, src, vars) => {
    if (strategy === 'compiled') {
      const cacheKey = `${lang}\u0000${src}`;
      let fn = fnCache.get(cacheKey);
      if (!fn) { fn = compileMessage(src, lang); fnCache.set(cacheKey, fn); }
      return fn(vars);
    }
    return render(getAst(src), vars, lang);
  };

  // 返回渲染细节，便于测试与告警判定
  const tInfo = (lang, key, vars = {}) => {
    for (const locale of buildChain(lang, fallback, chains)) {
      const src = dict[locale]?.[key];
      if (src !== undefined) {
        const fellBack = locale !== lang;
        if (fellBack) {
          const o = fallbackOverflow(lang);
          if (o.alert) onWarning?.({ type: 'fallback-overflow', lang, key, locale, ...o });
        }
        return { text: renderMessage(locale, src, vars), locale, fellBack };
      }
    }
    missingKeys.push({ lang, key });
    missing?.(key, lang);
    return { text: key, locale: null, fellBack: false };
  };

  // 回退语言平均串长 / 当前语言平均串长：>1 表示回退文案更长，有截断风险
  function fallbackOverflow(lang) {
    const fbLocale = buildChain(lang, fallback, chains).find((l) => l !== lang && dict[l]);
    if (!fbLocale) return { ratio: 1, threshold: widthThreshold, alert: false };
    const curVals = dict[lang] ? Object.values(dict[lang]) : [];
    // 当前语言完全没有词条 = 没有为它预留任何宽度，回退必溢出
    if (!curVals.length) return { ratio: Number.POSITIVE_INFINITY, threshold: widthThreshold, alert: true };
    const ratio = avg(Object.values(dict[fbLocale])) / avg(curVals);
    return { ratio: Number(ratio.toFixed(3)), threshold: widthThreshold, alert: ratio > widthThreshold };
  }

  // 各语言平均串长与相对默认语言的膨胀比，宽度按最长语言预留
  function widthReport() {
    const baseVals = Object.values(dict[fallback] ?? {});
    const baseAvg = baseVals.length ? avg(baseVals) : null;
    const rows = Object.keys(dict).map((locale) => {
      const a = avg(Object.values(dict[locale]));
      const ratioOverDefault = baseAvg ? Number((a / baseAvg).toFixed(3)) : null;
      return {
        locale,
        avg: Number(a.toFixed(2)),
        ratioOverDefault,
        alert: ratioOverDefault !== null && ratioOverDefault > widthThreshold,
      };
    });
    const longest = rows.reduce((m, r) => (r.avg > m.avg ? r : m), rows[0] ?? null);
    return {
      threshold: widthThreshold,
      rows,
      longest,
      reserveRatio: longest && baseAvg ? Number((longest.avg / baseAvg).toFixed(3)) : 1,
    };
  }

  return {
    t: (lang, key, vars) => tInfo(lang, key, vars).text,
    tInfo,
    fallbackChain: (lang) => buildChain(lang, fallback, chains),
    fallbackOverflow,
    widthReport,
    avgLength: (lang) => (dict[lang] ? Number(avg(Object.values(dict[lang])).toFixed(2)) : null),
    compile: (lang, key) => {
      const src = dict[lang]?.[key];
      if (src === undefined) throw new Error(`i18n: 缺少键 ${key}`);
      return compileMessage(src, lang);
    },
    // 旧接口保留
    plural(lang, n, forms) {
      const cat = pluralCategory(lang, n);
      return forms[cat] ?? forms.other ?? forms.one;
    },
    pluralCategories,
    pluralCategoryCount,
    pluralCategory,
    missing: () => [...missingKeys],
    has: (lang, key) => dict[lang]?.[key] !== undefined,
  };
}
