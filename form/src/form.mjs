// 表单：字段校验、失焦触发、联动清空（区分用户输入 / 程序写入）、
// 条件字段显隐、基于陈旧比值的保留策略、脏值收集、提交节流。
//
// 三条核心规则（详见 form/DESIGN.md）：
// 1. 联动清空规则：父字段收到「来自输入事件」的用户变更时，沿声明的联动图
//    求下游闭包，按固定顺序把所有后代（省→市→区）程序重置为初始空值，
//    同时清掉错误与 touched；程序写入 source='program'，永不触发校验。
// 2. 校验触发条件：校验只发生在 ① blur ② 已触摸字段的用户输入重校验
//    ③ submit 全量；未激活（隐藏）字段跳过；程序写入一律不校验。
// 3. 保留阈值：重新勾选开票时按 r = Δt / TTL 判定，r < θ 保留、r >= θ 清空，
//    θ 默认 1（比值到达数据有效期上界即过期）。税号 TTL 很长时 r 恒小于 1。
//
// 确定性：校验键固定排序遍历、错误表整体重建、联动闭包按声明顺序 BFS 且
// 校验过程不产生跨字段 mutation，同样的事件序列跑两次结果一致。

export const SOURCE_USER = 'user';
export const SOURCE_PROGRAM = 'program';

// 保留阈值（比值口径）：r = 两次填写间隔 Δt / 数据有效期 TTL。
// 题面边界为 1：r 到达有效期上界即视为过期，r >= 1 清空，r < 1 保留。
// 结论允许 ±20% 误差，对应容差带 [0.8, 1.2]；需要保守策略可显式传 0.8。
export const RETENTION_RATIO_THRESHOLD = 1;

// 陈旧比值；TTL 为 Infinity（未配置有效期）时自然得到 0（永不过期），
// TTL <= 0 视为有效期为零 → 比值上界 Inf（立即过期）。
export function stalenessRatio(elapsedMs, ttlMs) {
  if (ttlMs <= 0) return Number.POSITIVE_INFINITY;
  return elapsedMs / ttlMs;
}

// 保留决策纯函数：返回 'retain'（保留旧值）或 'clear'（程序清空）。
export function decideRetention({
  elapsedMs = 0,
  ttlMs,
  threshold = RETENTION_RATIO_THRESHOLD,
} = {}) {
  return stalenessRatio(elapsedMs, ttlMs) < threshold ? 'retain' : 'clear';
}

const isEmptyValue = (v) => v === '' || v === null || v === undefined;

export function createForm(initial, schema = {}, options = {}) {
  const initialValues = { ...initial };
  const values = { ...initial };
  const touched = new Set();
  let errors = {};
  let submitting = false;
  const listeners = new Set();

  const validators = Object.fromEntries(
    Object.entries(schema).map(([k, fns]) => [k, Array.isArray(fns) ? fns : [fns]]),
  );

  // ---- 联动图：parent -> 直接子字段，邻接保持声明顺序 ----
  const adjacency = new Map();
  const graphKeys = new Set();
  const addEdge = (parent, child) => {
    if (!adjacency.has(parent)) adjacency.set(parent, []);
    adjacency.get(parent).push(child);
    graphKeys.add(parent);
    graphKeys.add(child);
  };
  for (const [parent, children] of Object.entries(options.links ?? {})) {
    for (const child of [].concat(children)) addEdge(parent, child);
  }
  for (const edge of options.cascade ?? []) {
    const parent = edge.parent ?? edge.from;
    const children = edge.children ?? (edge.to != null ? [edge.to] : []);
    for (const child of children) addEdge(parent, child);
  }

  // 固定顺序的下游闭包（确定性 BFS；邻接按声明顺序；带环保护）。
  // 清空集合只取决于声明图，与对象键遍历/Map 迭代的偶然顺序无关。
  function descendantsOf(root) {
    const out = [];
    const seen = new Set([root]);
    const queue = [...(adjacency.get(root) ?? [])];
    while (queue.length) {
      const key = queue.shift();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(key);
      for (const child of adjacency.get(key) ?? []) {
        if (!seen.has(child)) queue.push(child);
      }
    }
    return out;
  }

  // ---- 条件激活（字段显隐 / 提交范围）----
  const activeOption = options.active;
  const isActive = (key, v = values) => {
    if (typeof activeOption === 'function') return activeOption(key, v);
    const predicate = activeOption && typeof activeOption === 'object' ? activeOption[key] : undefined;
    return typeof predicate === 'function' ? !!predicate(v, key) : true;
  };

  // ---- 陈旧保留策略 ----
  const retention = options.retention ?? {};
  const clock = typeof retention.clock === 'function' ? retention.clock : () => Date.now();
  const retentionThreshold = Number.isFinite(retention.threshold)
    ? retention.threshold
    : RETENTION_RATIO_THRESHOLD;
  const ttlOf = (key) => {
    const perField = retention.ttl?.[key];
    if (typeof perField === 'number') return perField;
    if (typeof retention.ttl === 'number') return retention.ttl;
    return Number.POSITIVE_INFINITY; // 未配置有效期：视为永不过期，恒保留
  };
  const filledAt = {}; // 字段最后一次「用户填入非空值」的时间戳

  // 所有可能参与状态迁移的字段，顺序由配置来源确定（不依赖运行时遍历）
  const allKeys = [
    ...new Set([
      ...Object.keys(initialValues),
      ...Object.keys(validators),
      ...graphKeys,
      ...(activeOption && typeof activeOption === 'object' ? Object.keys(activeOption) : []),
      ...(retention.ttl && typeof retention.ttl === 'object' ? Object.keys(retention.ttl) : []),
    ]),
  ];
  const activeState = new Map(allKeys.map((k) => [k, isActive(k)]));

  const emit = () => {
    const snapshot = {
      values: { ...values },
      errors: { ...errors },
      touched: new Set(touched),
    };
    for (const fn of listeners) fn(snapshot);
  };

  // 错误表始终按 key 排序落盘，保证同样状态下快照键序与内容确定
  function canonicalizeErrors() {
    const next = {};
    for (const key of Object.keys(errors).sort()) next[key] = errors[key];
    errors = next;
  }

  function runValidators(key) {
    const fns = validators[key] ?? [];
    for (const fn of fns) {
      const msg = fn(values[key], values);
      if (msg) return msg;
    }
    return null;
  }

  function validateField(key) {
    if (!isActive(key)) {
      delete errors[key];
      return true;
    }
    const msg = runValidators(key);
    if (msg) {
      errors[key] = msg;
      return false;
    }
    delete errors[key];
    return true;
  }

  // 程序写入：只改状态、不跑校验；reset 时连错误与触摸态一起复位
  function programWrite(key, value, { reset = false } = {}) {
    values[key] = value;
    delete errors[key];
    if (reset) touched.delete(key);
  }

  // 激活态迁移。两阶段：先读出所有迁移再应用，
  // 避免多个条件字段互相影响时的遍历顺序翻转。
  function reconcileActivation() {
    const transitions = [];
    for (const key of allKeys) {
      const wasActive = activeState.get(key) ?? true;
      const nowActive = isActive(key);
      if (wasActive !== nowActive) transitions.push({ key, nowActive });
    }
    for (const { key, nowActive } of transitions) {
      activeState.set(key, nowActive);
      if (!nowActive) {
        // 隐藏：值与填写时间保留，仅撤下错误——隐藏字段绝不报必填
        delete errors[key];
        continue;
      }
      // 重新显示：按 r = Δt / TTL 决定保留还是程序清空
      const ttl = ttlOf(key);
      if (filledAt[key] != null) {
        const elapsed = clock() - filledAt[key];
        if (decideRetention({ elapsedMs: elapsed, ttlMs: ttl, threshold: retentionThreshold }) === 'clear') {
          programWrite(key, initialValues[key] ?? '', { reset: true });
          delete filledAt[key];
        }
      }
    }
  }

  // 联动清空规则的落地：用户改了父字段 → 所有后代程序重置（不校验）
  function applyCascade(rootKey) {
    for (const child of descendantsOf(rootKey)) {
      programWrite(child, initialValues[child] ?? '', { reset: true });
    }
  }

  function normalizeSource(sourceOrOptions) {
    if (typeof sourceOrOptions === 'string') return sourceOrOptions;
    return sourceOrOptions?.source ?? SOURCE_USER;
  }

  return {
    // 用户输入事件入口（input/change）。第三参可传 { source } 或来源字符串。
    // 只有 user 来源会触发级联清空与「已触摸字段重校验」；
    // 程序来源（source:'program'）只更新状态，不进入校验器。
    onChange(key, value, sourceOrOptions = {}) {
      const source = normalizeSource(sourceOrOptions);
      values[key] = value;
      if (source === SOURCE_USER && !isEmptyValue(value)) filledAt[key] = clock();

      if (source === SOURCE_USER) applyCascade(key);

      reconcileActivation();

      if (source === SOURCE_USER && touched.has(key)) validateField(key);
      canonicalizeErrors();
      emit();
    },

    // 焦点离开：首次校验的常规时机
    onBlur(key) {
      touched.add(key);
      validateField(key);
      canonicalizeErrors();
      emit();
    },

    // 提交前全量校验：固定排序遍历，跳过未激活字段；错误表整体重建
    validate() {
      let ok = true;
      const next = {};
      for (const key of Object.keys(validators).sort()) {
        touched.add(key);
        if (!isActive(key)) continue;
        const msg = runValidators(key);
        if (msg) {
          next[key] = msg;
          ok = false;
        }
      }
      errors = next;
      emit();
      return ok;
    },

    // 程序写入入口（数据水合 / 外部状态同步）：默认不校验、不触发级联
    setValue(key, value, sourceOrOptions = {}) {
      const opts = typeof sourceOrOptions === 'string' ? { source: sourceOrOptions } : (sourceOrOptions ?? {});
      values[key] = value;
      if (opts.validate && touched.has(key) && isActive(key)) validateField(key);
      canonicalizeErrors();
      emit();
    },

    // 显式程序重置单个字段：回到初始值并清错误/触摸态，不校验
    clearField(key) {
      programWrite(key, initialValues[key] ?? '', { reset: true });
      canonicalizeErrors();
      emit();
    },

    // 显式触发某父字段的下游级联清空（程序语义，不校验）
    clearDependents(key) {
      applyCascade(key);
      canonicalizeErrors();
      emit();
    },

    isActive(key) {
      return isActive(key);
    },
    isTouched(key) {
      return touched.has(key);
    },

    dirty() {
      return Object.keys(initialValues).filter((k) => values[k] !== initialValues[k]);
    },
    get values() {
      return { ...values };
    },
    get errors() {
      return { ...errors };
    },
    isDisabled() {
      return submitting || Object.keys(errors).length > 0;
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    async submit(fn) {
      if (!this.validate()) return { ok: false, errors: { ...errors } };
      if (submitting) return { ok: false, reason: 'already' };
      submitting = true;
      emit();
      try {
        const r = await fn({ ...values });
        return { ok: true, value: r };
      } catch (err) {
        return { ok: false, error: err };
      } finally {
        submitting = false;
        emit();
      }
    },
  };
}

// ---------------------------------------------------------------------------
// 业务场景：省市区三级联动 + 「是否开票」勾选展开税号
// 这是挂在状态机上的转移表 / 字段规则配置；引擎本身不含任何业务字段名。
// ---------------------------------------------------------------------------

// 确定性的省市区数据（无外部依赖，测试可重复）
export const REGIONS = [
  {
    province: '广东省',
    cities: [
      { city: '广州市', districts: ['越秀区', '天河区', '番禺区'] },
      { city: '深圳市', districts: ['南山区', '福田区', '宝安区'] },
      { city: '珠海市', districts: ['香洲区', '金湾区'] },
    ],
  },
  {
    province: '浙江省',
    cities: [
      { city: '杭州市', districts: ['西湖区', '余杭区', '滨江区'] },
      { city: '宁波市', districts: ['海曙区', '鄞州区'] },
    ],
  },
  {
    province: '北京市',
    cities: [
      { city: '北京市', districts: ['东城区', '西城区', '海淀区', '朝阳区'] },
    ],
  },
];

export function listProvinces() {
  return REGIONS.map((r) => r.province);
}

export function listCities(province) {
  const region = REGIONS.find((r) => r.province === province);
  return region ? region.cities.map((c) => c.city) : [];
}

export function listDistricts(province, city) {
  const region = REGIONS.find((r) => r.province === province);
  const target = region?.cities.find((c) => c.city === city);
  return target ? [...target.districts] : [];
}

export const requiredRule = (message = '必填') => (value) => (isEmptyValue(value) ? message : null);

// 税号宽松格式：15-20 位大写字母或数字（统一社会信用代码为 18 位）
export function taxIdRule(value) {
  const s = String(value ?? '').trim();
  if (!s) return '请输入税号';
  if (!/^[0-9A-Z]{15,20}$/.test(s)) return '税号应为 15-20 位大写字母或数字';
  return null;
}

// 税号是极少变更的标识数据，默认有效期取 10 年：
// 一次「取消勾选→重新勾选」的间隔远小于 TTL，r 恒小于 1，按规则永远保留。
export const DEFAULT_TAX_ID_TTL_MS = 10 * 365 * 24 * 60 * 60 * 1000;

// 创建题目所述表单。options:
//   clock              注入时钟（测试用假时钟；默认 Date.now）
//   taxIdTtlMs         税号数据有效期 TTL（默认 10 年）
//   retentionThreshold 保留比值阈值 θ（默认 1）
export function createRegionInvoiceForm(options = {}) {
  const clock = typeof options.clock === 'function' ? options.clock : () => Date.now();
  const form = createForm(
    { province: '', city: '', district: '', invoiceEnabled: false, taxId: '' },
    {
      province: [requiredRule('请选择省份')],
      city: [requiredRule('请选择城市')],
      district: [requiredRule('请选择区/县')],
      taxId: [taxIdRule],
    },
    {
      // 联动转移表：省变化 → 市被清空；市变化 → 区被清空；
      // 省变化的下游闭包自动包含市与区（市的子节点区）。
      links: { province: ['city'], city: ['district'] },
      // 条件激活：只有勾选开票时税号才可见、才参与必填校验
      active: { taxId: (v) => v.invoiceEnabled === true },
      // 重新勾选时的保留/清空策略
      retention: {
        ttl: { taxId: options.taxIdTtlMs ?? DEFAULT_TAX_ID_TTL_MS },
        threshold: options.retentionThreshold ?? RETENTION_RATIO_THRESHOLD,
        clock,
      },
    },
  );

  Object.assign(form, {
    regions: REGIONS,
    listProvinces,
    listCities,
    listDistricts,
    // 以下方法对应真实控件的 DOM 事件入口，来源一律标记为 user：
    // 真实页面里它们由 select/checkbox/input 的 change/blur 事件调用。
    selectProvince(value) {
      form.onChange('province', value, { source: SOURCE_USER });
    },
    selectCity(value) {
      form.onChange('city', value, { source: SOURCE_USER });
    },
    selectDistrict(value) {
      form.onChange('district', value, { source: SOURCE_USER });
    },
    toggleInvoice(checked) {
      form.onChange('invoiceEnabled', checked === true, { source: SOURCE_USER });
    },
    editTaxId(value) {
      form.onChange('taxId', value, { source: SOURCE_USER });
    },
    blurField(key) {
      form.onBlur(key);
    },
  });

  return form;
}
