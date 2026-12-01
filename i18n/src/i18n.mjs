
// 国际化：插值、复数、回退链、缺键上报
export function createI18n({ dict = {}, fallback = 'en', missing } = {}) {
  const missingKeys = [];
  return {
    t(lang, key, vars = {}) {
      const chain = [lang, fallback].filter(Boolean);
      for (const l of chain) {
        const v = dict[l]?.[key];
        if (v !== undefined) {
          return String(v).replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? String(vars[k]) : m));
        }
      }
      missingKeys.push({ lang, key });
      missing?.(key, lang);
      return key;
    },
    // 复数：按语言给不同类别
    plural(lang, n, forms) {
      if (lang === 'zh' || lang === 'ja') return forms.other ?? forms.one;
      if (lang === 'ru') {
        const m10 = n % 10, m100 = n % 100;
        if (m10 === 1 && m100 !== 11) return forms.one;
        if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return forms.few;
        return forms.many ?? forms.other;
      }
      return n === 1 ? forms.one : forms.other;
    },
    missing() { return [...missingKeys]; },
    has(lang, key) { return dict[lang]?.[key] !== undefined; },
  };
}
