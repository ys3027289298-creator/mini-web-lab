// 方案对比，各测「首屏体积（字节）」与「渲染耗时（ns/次）」并按两项排序：
//   A runtime   ：运行期查 AST 表（带词典 + 解释器，AST 懒解析并缓存）
//   B lazy      ：首次渲染时才把消息编成函数（带词典 + 编译器）
//   C precompiled：构建期全部内联成函数（首屏只带函数表 + 复数表，无解析器）
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createI18n, compileMessage } from '../src/i18n.mjs';

const LOCALES = ['zh', 'en', 'de', 'fr', 'ru', 'ar'];
const CATS = { zh: ['other'], en: ['one', 'other'], de: ['one', 'other'], fr: ['one', 'other'], ru: ['one', 'few', 'many'], ar: ['zero', 'one', 'two', 'few', 'many', 'other'] };

// 固定模板生成可复现词典：普通插值、plural、select 混合
function buildDict(keysPerLocale) {
  const dict = {};
  for (const lang of LOCALES) {
    dict[lang] = {};
    for (let i = 0; i < keysPerLocale; i++) {
      const kind = i % 3;
      if (kind === 0) dict[lang][`plain_${i}`] = `${lang} message {name} {count} tail`;
      if (kind === 1) {
        const branches = CATS[lang].map((c) => `${c} {# item ${i}}`).join(' ');
        dict[lang][`plural_${i}`] = `{count, plural, ${branches}}`;
      }
      if (kind === 2) dict[lang][`select_${i}`] = `{gender, select, male {M {name} ${i}} female {F {name} ${i}} other {O {name} ${i}}}`;
    }
  }
  return dict;
}

const KEYS = 120;
const dict = buildDict(KEYS);
const samples = [];
for (const lang of LOCALES) for (const key of Object.keys(dict[lang])) {
  samples.push([lang, key, { count: (samples.length * 7) % 23, name: 'Sam', gender: samples.length % 2 ? 'male' : 'other' }]);
}

const srcPath = fileURLToPath(new URL('../src/i18n.mjs', import.meta.url));
const interpreterSrc = readFileSync(srcPath, 'utf8');
const parserCut = interpreterSrc.indexOf('// ===== 模板解析');
const pluralDepSrc = interpreterSrc.slice(0, parserCut); // 复数查表部分，编译产物的唯一运行时依赖
const dictBytes = Buffer.byteLength(JSON.stringify(dict));

// 构建期预编译：每条消息 -> 函数源码（构建期一次性成本，不计入首屏）
const prebuilt = {};
for (const lang of LOCALES) for (const key of Object.keys(dict[lang])) {
  prebuilt[`${lang}.${key}`] = compileMessage(dict[lang][key], lang);
}
// 首屏拿到的是已实例化的函数表：序列化体积 + 复数表依赖
const prebuiltTableSrc = Object.fromEntries(
  Object.entries(prebuilt).map(([k, fn]) => [k, String(fn)]),
);
const precompiledPayload = Buffer.byteLength(JSON.stringify(prebuiltTableSrc)) + Buffer.byteLength(pluralDepSrc);

const runtime = createI18n({ dict, strategy: 'runtime' });
const lazy = createI18n({ dict, strategy: 'compiled' });
const runtimePayload = dictBytes + Buffer.byteLength(interpreterSrc);
const lazyPayload = dictBytes + Buffer.byteLength(interpreterSrc); // 懒编译仍要带编译器与词典

const ITER = 50;
function bench(fn) {
  for (const s of samples) fn(...s); // 预热：填满缓存（runtime 解析、lazy 编译）
  const times = [];
  for (let r = 0; r < ITER; r++) {
    const t0 = process.hrtime.bigint();
    for (const s of samples) fn(...s);
    times.push(Number(process.hrtime.bigint() - t0) / samples.length);
  }
  times.sort((a, b) => a - b);
  return { p50: times[Math.floor(times.length / 2)], min: times[0] };
}

// C 方案的渲染入口：直接调函数表，无解析、无逐键 Map 查询
const precompiledRender = (lang, key, vars) => prebuilt[`${lang}.${key}`](vars);

const rtWarm = bench((l, k, v) => runtime.t(l, k, v));
const lazyWarm = bench((l, k, v) => lazy.t(l, k, v));
const preWarm = bench(precompiledRender);

const rows = [
  { strategy: 'A runtime 运行期查表', payload: runtimePayload, warm: rtWarm },
  { strategy: 'B lazy 首渲染才编译', payload: lazyPayload, warm: lazyWarm },
  { strategy: 'C precompiled 构建期内联', payload: precompiledPayload, warm: preWarm },
];

// 冷启：全新实例 + 首条消息的一次性成本
const cold = (strategy) => {
  const t0 = process.hrtime.bigint();
  const fresh = createI18n({ dict, strategy });
  fresh.t('en', 'plural_1', { count: 5 });
  return Number(process.hrtime.bigint() - t0);
};
const coldA = cold('runtime');
const coldB = cold('compiled');
const t0c = process.hrtime.bigint();
precompiledRender('en', 'plural_1', { count: 5 }); // 函数已在表里，只剩一次调用
const coldC = Number(process.hrtime.bigint() - t0c);

let mismatch = 0;
for (const [lang, key, vars] of samples) {
  if (runtime.t(lang, key, vars) !== precompiledRender(lang, key, vars)) mismatch++;
}

const fmt = (ns) => `${ns.toFixed(1)} ns`;
console.log(`词典：${LOCALES.length} 语言 × ${KEYS} 键 = ${samples.length} 条消息，稳态迭代 ${ITER} 轮\n`);
console.log('① 首屏体积（字节，越小越好）：');
[...rows].sort((a, b) => a.payload - b.payload).forEach((r, i) =>
  console.log(`  ${i + 1}. ${r.strategy.padEnd(26)} ${r.payload} B`));
console.log('\n② 稳态渲染耗时（ns/次，越小越好）：');
[...rows].sort((a, b) => a.warm.p50 - b.warm.p50).forEach((r, i) =>
  console.log(`  ${i + 1}. ${r.strategy.padEnd(26)} p50 ${fmt(r.warm.p50)}  min ${fmt(r.warm.min)}`));
console.log('\n③ 冷启一次性成本（ns）：');
console.log(`  A runtime        ${coldA}`);
console.log(`  B lazy           ${coldB}（首次渲染付编译费）`);
console.log(`  C precompiled    ${coldC}（构建期已付，首屏只调用）`);
console.log('');
console.log(`C 相对 A：体积 ${(precompiledPayload / runtimePayload).toFixed(2)}×，` +
  `渲染 ${(preWarm.p50 / rtWarm.p50).toFixed(2)}× 耗时`);
console.log(`输出一致性：${mismatch === 0 ? '全部 ' + samples.length + ' 条相同 ✓' : mismatch + ' 条不一致 ✗'}`);
console.log('\n选型：按首屏体积选 A；按渲染耗时，词典/语言数量大且同屏渲染密集时 C 占优，' +
  '词典小或按需懒加载时 A 更划算（解析结果缓存后差距收窄）。B 只在无法接入构建期时折中使用。');
