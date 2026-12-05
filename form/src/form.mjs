
// 表单：字段校验、联动禁用、脏值收集、提交节流
export function createForm(initial, schema = {}) {
  const values = { ...initial };
  const touched = new Set();
  const errors = {};
  let submitting = false;
  const listeners = new Set();
  const emit = () => { for (const fn of listeners) fn({ values: { ...values }, errors: { ...errors }, touched: new Set(touched) }); };
  const validators = Object.fromEntries(
    Object.entries(schema).map(([k, fns]) => [k, Array.isArray(fns) ? fns : [fns]])
  );
  function validateField(k) {
    const fns = validators[k] ?? [];
    for (const fn of fns) {
      const msg = fn(values[k], values);
      if (msg) { errors[k] = msg; return false; }
    }
    delete errors[k];
    return true;
  }
  return {
    onChange(k, v) { values[k] = v; if (touched.has(k)) validateField(k); emit(); },
    onBlur(k) { touched.add(k); validateField(k); emit(); },
    validate() {
      let ok = true;
      for (const k of Object.keys(validators)) { if (!validateField(k)) ok = false; touched.add(k); }
      emit();
      return ok;
    },
    dirty() {
      return Object.keys(initial).filter((k) => values[k] !== initial[k]);
    },
    get values() { return { ...values }; },
    get errors() { return { ...errors }; },
    isDisabled() { return submitting || Object.keys(errors).length > 0; },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    async submit(fn) {
      if (!this.validate()) return { ok: false, errors: { ...errors } };
      if (submitting) return { ok: false, reason: 'already' };
      submitting = true; emit();
      try { const r = await fn({ ...values }); return { ok: true, value: r }; }
      catch (err) { return { ok: false, error: err }; }
      finally { submitting = false; emit(); }
    },
  };
}
