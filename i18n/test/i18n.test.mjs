
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createI18n,
  parseMessage,
  pluralCategory,
  pluralCategories,
  pluralCategoryCount,
  compileMessage,
} from '../src/i18n.mjs';

// ===== 旧接口保持兼容 =====
const legacy = createI18n({
  dict: { zh: { hi: '你好 {name}', only: '仅中文' }, en: { hi: 'Hi {name}' } },
});

test('当前语言命中', () => {
  assert.equal(legacy.t('zh', 'hi', { name: '张三' }), '你好 张三');
});
test('缺失变量保留占位', () => {
  assert.equal(legacy.t('zh', 'hi', {}), '你好 {name}');
});
test('回退到默认语言', () => {
  assert.equal(legacy.t('ja', 'hi', { name: 'X' }), 'Hi X');
});
test('完全缺失返回键名并记录', () => {
  assert.equal(legacy.t('zh', 'nope'), 'nope');
  assert.deepEqual(legacy.missing(), [{ lang: 'zh', key: 'nope' }]);
});
test('中文无复数变化', () => {
  assert.equal(legacy.plural('zh', 5, { one: '个', other: '个' }), '个');
});
test('英文单数', () => {
  assert.equal(legacy.plural('en', 1, { one: 'item', other: 'items' }), 'item');
});
test('英文复数', () => {
  assert.equal(legacy.plural('en', 2, { one: 'item', other: 'items' }), 'items');
});
test('俄语 1 用 one', () => {
  assert.equal(legacy.plural('ru', 1, { one: 'a', few: 'b', many: 'c' }), 'a');
});
test('俄语 3 用 few', () => {
  assert.equal(legacy.plural('ru', 3, { one: 'a', few: 'b', many: 'c' }), 'b');
});
test('俄语 11 用 many', () => {
  assert.equal(legacy.plural('ru', 11, { one: 'a', few: 'b', many: 'c' }), 'c');
});
test('has 判断', () => {
  assert.equal(legacy.has('zh', 'only'), true);
  assert.equal(legacy.has('en', 'only'), false);
});

// ===== 整句模板：语序由翻译决定，不再拼字符串 =====
const i18n = createI18n({
  dict: {
    zh: {
      total: '共 {count} 条',
      items: '{count, plural, other {# 条结果}}',
    },
    en: {
      total: '{count, plural, one {# item} other {# items}}',
      welcome: '{gender, select, male {Dear Mr. {name}} female {Dear Ms. {name}} other {Dear {name}}}',
    },
    de: {
      total: '{count, plural, one {# Artikel} other {# Artikel}}',
      welcome: 'Guten Tag, {name}!',
    },
    ru: {
      total: '{count, plural, one {# штука} few {# штуки} many {# штук}}',
    },
  },
});

test('英文 one/other 两档：语序在模板里', () => {
  assert.equal(i18n.t('en', 'total', { count: 1 }), '1 item');
  assert.equal(i18n.t('en', 'total', { count: 5 }), '5 items');
});
test('中文不分复数，只有 other 一套', () => {
  assert.equal(i18n.t('zh', 'total', { count: 1 }), '共 1 条');
  assert.equal(i18n.t('zh', 'total', { count: 100 }), '共 100 条');
});
test('俄语三档 one/few/many', () => {
  assert.equal(i18n.t('ru', 'total', { count: 1 }), '1 штука');
  assert.equal(i18n.t('ru', 'total', { count: 3 }), '3 штуки');
  assert.equal(i18n.t('ru', 'total', { count: 11 }), '11 штук');
});
test('select 分支与嵌套占位', () => {
  assert.equal(i18n.t('en', 'welcome', { gender: 'male', name: 'Tom' }), 'Dear Mr. Tom');
  assert.equal(i18n.t('en', 'welcome', { gender: 'other', name: 'Sam' }), 'Dear Sam');
});

// ===== 复数规则按语言查表：类别数 = 要准备的文案套数 =====
test('类别表：zh 1 套、en 2 套、ru 3 套、ar 6 套', () => {
  assert.deepEqual(pluralCategories('zh'), ['other']);
  assert.deepEqual(pluralCategories('en'), ['one', 'other']);
  assert.deepEqual(pluralCategories('ru'), ['one', 'few', 'many']);
  assert.equal(pluralCategoryCount('ar'), 6);
  assert.equal(pluralCategoryCount('zh'), 1);
});
test('查表而非写死「>1 用复数」', () => {
  assert.equal(pluralCategory('ru', 21), 'one');
  assert.equal(pluralCategory('ru', 22), 'few');
  assert.equal(pluralCategory('ru', 25), 'many');
  assert.equal(pluralCategory('fr', 0), 'one'); // 法语 0 归 one
  assert.equal(pluralCategory('ar', 2), 'two');
  assert.equal(pluralCategory('zh', 999), 'other');
});
test('小数统一落 other', () => {
  assert.equal(pluralCategory('en', 1.5), 'other');
});
test('未知语言回退到默认规则不抛错', () => {
  assert.equal(pluralCategory('xx', 1), 'one');
  assert.equal(pluralCategoryCount('xx'), 2);
});

// ===== 回退链：去区域、去重保序、可自定义 =====
test('区域标签先剥区域再回默认语言', () => {
  assert.deepEqual(i18n.fallbackChain('zh-TW'), ['zh-TW', 'zh', 'en']);
});
test('自定义回退链', () => {
  const i = createI18n({ dict: {}, fallback: 'en', chains: { de: ['en', 'zh'] } });
  assert.deepEqual(i.fallbackChain('de'), ['de', 'en', 'zh']);
});
test('回退命中并标记来源', () => {
  const info = i18n.tInfo('ru', 'welcome', { name: 'X' });
  assert.equal(info.fellBack, true);
  assert.equal(info.locale, 'en');
  assert.equal(info.text, 'Dear X');
});

// ===== 串长溢出与宽度告警 =====
const warnI18n = createI18n({
  dict: {
    en: { a: 'Save', b: 'Delete', c: 'Settings' },
    de: { a: 'Speichern', b: 'Löschen', c: 'Einstellungen' },
  },
  widthThreshold: 1.3,
});

test('回退溢出比 = 回退语言平均串长 / 当前语言平均串长', () => {
  const o = warnI18n.fallbackOverflow('de');
  const enAvg = (4 + 6 + 8) / 3;
  const deAvg = (9 + 7 + 13) / 3;
  assert.ok(Math.abs(o.ratio - Number((enAvg / deAvg).toFixed(3))) < 1e-9);
  assert.equal(o.alert, false); // 当前是更长的德语，回退到英文不会溢出
});
test('短语言回退到长语言且超阈值即告警', () => {
  const shortI18n = createI18n({
    dict: {
      en: { a: 'Speichern Sie jetzt', b: 'Löschen Sie diese Datei' },
      zh: { a: '保存', b: '删除' },
    },
    fallback: 'en',
    widthThreshold: 1.3,
  });
  const o = shortI18n.fallbackOverflow('zh');
  assert.equal(o.alert, true);
  assert.ok(o.ratio > 1.3);
});
test('回退渲染时触发 onWarning', () => {
  const warns = [];
  const i = createI18n({
    dict: { en: { a: 'A very long English sentence here' }, zh: { a: '短' } },
    onWarning: (w) => warns.push(w),
  });
  i.t('zh', 'b'); // 完全缺键，不算回退
  i.t('zh', 'a'); // 命中自身，不回退
  const i2 = createI18n({
    dict: { en: { a: 'A very long English sentence here' }, ja: { a: '短い' } },
    onWarning: (w) => warns.push(w),
  });
  i2.t('ja', 'a'); // ja 有自身键，不回退
  i2.t('ko', 'a'); // ko 缺键回退 en，且 en 串更长 -> 告警
  assert.equal(warns.length, 1);
  assert.equal(warns[0].type, 'fallback-overflow');
  assert.equal(warns[0].lang, 'ko');
});
test('宽度报告按最长语言给预留比例', () => {
  const r = warnI18n.widthReport();
  assert.equal(r.longest.locale, 'de');
  assert.ok(r.reserveRatio > 1);
  assert.equal(typeof r.rows[0].ratioOverDefault, 'number');
});

// ===== 渲染稳定性：与对象键遍历顺序无关，两次渲染一致 =====
test('复数分支顺序打乱结果不变', () => {
  const normal = '{count, plural, one {# item} other {# items}}';
  const swapped = '{count, plural, other {# items} one {# item}}';
  for (const src of [normal, swapped]) {
    assert.equal(compileMessage(src, 'en')({ count: 1 }), '1 item');
    assert.equal(compileMessage(src, 'en')({ count: 2 }), '2 items');
  }
});
test('同一份文案渲染两次完全一致', () => {
  const vars = { count: 7, name: 'X', gender: 'female' };
  const a = i18n.t('en', 'welcome', vars);
  const b = i18n.t('en', 'welcome', vars);
  assert.equal(a, b);
  // 同一模板的 AST 也是稳定值，重复解析结构一致
  const src = '{count, plural, one {# item} other {# items}}';
  assert.deepEqual(parseMessage(src), parseMessage(src));
});
test('AST 分支是数组，不依赖键遍历顺序', () => {
  const ast = parseMessage('{n, plural, many {m} few {f} one {o} other {x}}');
  const pluralNode = ast.find((n) => n.t === 'plural');
  assert.deepEqual(pluralNode.branches.map(([k]) => k), ['many', 'few', 'one', 'other']);
  assert.equal(i18n.t('ru', 'total', { count: 1 }), '1 штука'); // 顺序乱仍按类别查
});

// ===== 两种策略产出必须一致 =====
test('runtime 与 compiled 渲染结果一致', () => {
  const dict = {
    en: { total: '{count, plural, one {# item} other {# items}}', welcome: '{gender, select, male {Dear Mr. {name}} other {Dear {name}}}' },
    ru: { total: '{count, plural, one {# штука} few {# штуки} many {# штук}}' },
  };
  const rt = createI18n({ dict, strategy: 'runtime' });
  const cp = createI18n({ dict, strategy: 'compiled' });
  for (const [lang, key, vars] of [
    ['en', 'total', { count: 0 }], ['en', 'total', { count: 1 }], ['en', 'total', { count: 42 }],
    ['en', 'welcome', { gender: 'male', name: 'Tom' }], ['en', 'welcome', { name: 'Sam' }],
    ['ru', 'total', { count: 3 }], ['ru', 'total', { count: 11 }],
  ]) {
    assert.equal(rt.t(lang, key, vars), cp.t(lang, key, vars), `${lang}/${key}/${JSON.stringify(vars)}`);
  }
});
