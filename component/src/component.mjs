
// 组件：props 校验、生命周期顺序、错误边界
export function defineComponent({ name = 'Anon', props = {}, setup, render }) {
  const required = Object.entries(props).filter(([, v]) => v.required).map(([k]) => k);
  return {
    name,
    mount(input) {
      const errs = required.filter((k) => input?.[k] === undefined);
      if (errs.length) throw new Error(`${name} 缺少 props: ${errs.join(',')}`);
      const hooks = [];
      const ctx = { props: input ?? {}, onMount: (fn) => hooks.push(fn) };
      const state = setup ? setup(ctx) : {};
      return {
        state,
        async mounted() { for (const fn of hooks) await fn(); },
        render: () => render({ ...state, props: ctx.props }),
      };
    },
  };
}

export function createErrorBoundary(fallback) {
  return {
    async run(fn) {
      try { return await fn(); }
      catch (err) { return fallback(err); }
    },
  };
}
