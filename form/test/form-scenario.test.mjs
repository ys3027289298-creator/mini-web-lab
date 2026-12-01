import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createForm,
  createRegionInvoiceForm,
  stalenessRatio,
  decideRetention,
  RETENTION_RATIO_THRESHOLD,
  DEFAULT_TAX_ID_TTL_MS,
  SOURCE_USER,
  requiredRule,
  taxIdRule,
  listProvinces,
  listCities,
  listDistricts,
} from '../src/form.mjs';

// 18 位合法形状的统一社会信用代码（测试用）
const TAX_ID = '91440300MA5D8X2K3B';

function fakeClock(start = 0) {
  let t = start;
  return {
    now: () => t,
    advance(ms) {
      t += ms;
    },
  };
}

test('保留阈值是比值口径：r=Δt/TTL，边界 r=1 清空', () => {
  assert.equal(RETENTION_RATIO_THRESHOLD, 1);
  assert.equal(stalenessRatio(500, 1000), 0.5);
  assert.equal(stalenessRatio(1000, 1000), 1);
  assert.ok(stalenessRatio(1001, 1000) > 1);
  assert.equal(stalenessRatio(1000, Number.POSITIVE_INFINITY), 0);

  assert.equal(decideRetention({ elapsedMs: 999, ttlMs: 1000 }), 'retain');
  assert.equal(decideRetention({ elapsedMs: 1000, ttlMs: 1000 }), 'clear'); // 边界算过期
  assert.equal(decideRetention({ elapsedMs: 1001, ttlMs: 1000 }), 'clear');
  // 保守阈值 θ=0.8：r=0.9 即清空（20% 容差带内的可选取值）
  assert.equal(decideRetention({ elapsedMs: 900, ttlMs: 1000, threshold: 0.8 }), 'clear');
  assert.equal(decideRetention({ elapsedMs: 700, ttlMs: 1000, threshold: 0.8 }), 'retain');
});

test('未交互时不报错；validate 全量校验跳过未激活的税号', () => {
  const f = createRegionInvoiceForm();
  assert.deepEqual(f.errors, {});
  assert.equal(f.values.taxId, '');
  assert.equal(f.isActive('taxId'), false);

  assert.equal(f.validate(), false);
  assert.ok(f.errors.province, '省必填');
  assert.ok(f.errors.city, '市必填');
  assert.ok(f.errors.district, '区必填');
  assert.equal(f.errors.taxId, undefined, '未勾选开票时税号隐藏，不校验');
  assert.equal(f.errors.invoiceEnabled, undefined);
});

test('核心坑：改省联动清空市/区，程序置空不触发必填错误', () => {
  const f = createRegionInvoiceForm();
  f.selectProvince('广东省');
  f.selectCity('深圳市');
  f.selectDistrict('南山区');
  f.blurField('province');
  f.blurField('city');
  f.blurField('district');
  assert.deepEqual(f.errors, {});
  assert.deepEqual(f.listCities(f.values.province), ['广州市', '深圳市', '珠海市']);

  // 用户改省 —— 联动在同一事件内程序清空市、区
  f.selectProvince('浙江省');

  assert.equal(f.values.province, '浙江省');
  assert.equal(f.values.city, '');
  assert.equal(f.values.district, '');
  assert.equal(f.errors.city, undefined);
  assert.equal(f.errors.district, undefined);
  assert.equal(f.errors.province, undefined);
  // 被联动清空的下游字段回到未触摸态，等用户再次交互（失焦）才校验
  assert.equal(f.isTouched('city'), false);
  assert.equal(f.isTouched('district'), false);

  assert.deepEqual(listProvinces(), ['广东省', '浙江省', '北京市']);
  assert.deepEqual(f.listCities('浙江省'), ['杭州市', '宁波市']);
  assert.deepEqual(f.listDistricts('浙江省', '杭州市'), ['西湖区', '余杭区', '滨江区']);
  assert.deepEqual(f.listDistricts('广东省', '深圳市'), ['南山区', '福田区', '宝安区']);
  assert.deepEqual(listCities('不存在的省'), []);
  assert.deepEqual(listDistricts('广东省', '不存在的市'), []);

  // 市/区已回到初始空值，脏值只剩省
  assert.deepEqual(f.dirty(), ['province']);
});

test('判据是来源：用户清空已填城市报必填；程序清空不报', () => {
  // 用户把城市选回空项（user 来源，且字段已触摸）→ 校验
  const userClear = createRegionInvoiceForm();
  userClear.selectProvince('广东省');
  userClear.selectCity('深圳市');
  userClear.blurField('city');
  assert.equal(userClear.errors.city, undefined);
  userClear.selectCity('');
  assert.equal(userClear.values.city, '');
  assert.equal(userClear.errors.city, '请选择城市');

  // 改省引发的程序清空（program 来源）→ 不校验
  const programClear = createRegionInvoiceForm();
  programClear.selectProvince('广东省');
  programClear.selectCity('深圳市');
  programClear.blurField('city');
  programClear.selectProvince('浙江省');
  assert.equal(programClear.values.city, '');
  assert.equal(programClear.errors.city, undefined);

  // 显式程序重置 API 同样静默，并复位触摸态
  const explicit = createRegionInvoiceForm();
  explicit.selectProvince('广东省');
  explicit.blurField('province');
  explicit.clearField('province');
  assert.equal(explicit.values.province, '');
  assert.equal(explicit.errors.province, undefined);
  assert.equal(explicit.isTouched('province'), false);
});

test('来源门控：program 写入不调用校验器；user 写入在触摸后才调用', () => {
  let calls = 0;
  const counting = (v) => {
    calls += 1;
    return v ? null : '必填';
  };
  const f = createForm({ a: '' }, { a: counting });

  f.onBlur('a'); // 首次校验
  assert.equal(calls, 1);
  assert.equal(f.errors.a, '必填');

  f.onChange('a', 'x', { source: 'program' }); // 程序改值：不进入校验器
  assert.equal(calls, 1);

  f.onChange('a', 'y'); // 用户输入且已触摸：实时重校验
  assert.equal(calls, 2);
  assert.equal(f.errors.a, undefined);

  // 未触摸的用户输入同样不校验（失焦才校验）
  const g = createForm({ b: '' }, { b: counting });
  g.onChange('b', '');
  assert.equal(calls, 2);
  assert.equal(g.errors.b, undefined);
});

test('取消勾选开票：税号隐藏不报错，值保留，提交仍携带', async () => {
  const clock = fakeClock(0);
  const f = createRegionInvoiceForm({ clock: clock.now, taxIdTtlMs: 10_000_000_000 });

  f.toggleInvoice(true);
  f.editTaxId(TAX_ID);
  f.blurField('taxId');
  assert.equal(f.errors.taxId, undefined);
  assert.equal(f.isActive('taxId'), true);

  f.toggleInvoice(false); // 取消勾选 → 隐藏
  assert.equal(f.isActive('taxId'), false);
  assert.equal(f.values.taxId, TAX_ID, '隐藏期间保留已填税号');
  assert.equal(f.errors.taxId, undefined, '隐藏不得产生必填错误');

  // 地区填完
  f.selectProvince('广东省');
  f.selectCity('深圳市');
  f.selectDistrict('南山区');
  f.blurField('province');
  f.blurField('city');
  f.blurField('district');

  const r = await f.submit(async (v) => v.taxId);
  assert.equal(r.ok, true);
  assert.equal(r.value, TAX_ID);
});

test('重新勾选时按比值保留/清空：r<1 保留，r>=1 清空且静默', () => {
  // r = 0.999 < 1 → 保留上次税号
  {
    const c = fakeClock(0);
    const f = createRegionInvoiceForm({ clock: c.now, taxIdTtlMs: 1000 });
    f.toggleInvoice(true);
    f.editTaxId(TAX_ID);
    f.toggleInvoice(false);
    c.advance(999);
    f.toggleInvoice(true);
    assert.equal(f.values.taxId, TAX_ID);
    assert.equal(f.errors.taxId, undefined);
  }

  // r = 1（恰好一个有效期）→ 清空；程序清空不报错，失焦后才报必填
  {
    const c = fakeClock(0);
    const f = createRegionInvoiceForm({ clock: c.now, taxIdTtlMs: 1000 });
    f.toggleInvoice(true);
    f.editTaxId(TAX_ID);
    f.toggleInvoice(false);
    c.advance(1000);
    f.toggleInvoice(true);
    assert.equal(f.values.taxId, '', 'r=1 到达有效期上界，清空');
    assert.equal(f.errors.taxId, undefined, '策略清空是程序写入，不触发校验');
    assert.equal(f.isTouched('taxId'), false);
    f.blurField('taxId');
    assert.equal(f.errors.taxId, '请输入税号');
  }

  // r > 1 → 清空
  {
    const c = fakeClock(0);
    const f = createRegionInvoiceForm({ clock: c.now, taxIdTtlMs: 1000 });
    f.toggleInvoice(true);
    f.editTaxId(TAX_ID);
    f.toggleInvoice(false);
    c.advance(1001);
    f.toggleInvoice(true);
    assert.equal(f.values.taxId, '');
  }
});

test('反例：税号有效期很长，比值恒小于 1，反复勾选永远保留', () => {
  const c = fakeClock(0);
  const f = createRegionInvoiceForm({ clock: c.now, taxIdTtlMs: DEFAULT_TAX_ID_TTL_MS });

  f.toggleInvoice(true);
  f.editTaxId(TAX_ID);
  for (let i = 0; i < 12; i += 1) {
    c.advance(30 * 24 * 60 * 60 * 1000); // 每次间隔约 30 天
    f.toggleInvoice(false);
    c.advance(1);
    f.toggleInvoice(true);
    assert.equal(f.values.taxId, TAX_ID);
  }
  c.advance(365 * 24 * 60 * 60 * 1000); // 累计约 1 年
  f.toggleInvoice(false);
  f.toggleInvoice(true);
  assert.equal(f.values.taxId, TAX_ID);
  assert.ok(stalenessRatio(c.now(), DEFAULT_TAX_ID_TTL_MS) < 1);
});

test('确定性：联动图声明/遍历顺序不同，同一事件序列结果不翻转', () => {
  const initial = { province: '', city: '', district: '' };
  const schema = {
    province: [requiredRule('请选择省份')],
    city: [requiredRule('请选择城市')],
    district: [requiredRule('请选择区')],
  };
  const script = (f) => {
    f.onChange('province', '广东省');
    f.onChange('city', '深圳市');
    f.onChange('district', '南山区');
    f.onBlur('province');
    f.onBlur('city');
    f.onBlur('district');
    f.onChange('province', '浙江省'); // 触发级联清空
    return f.validate();
  };

  const chain = createForm(initial, schema, { links: { province: ['city'], city: ['district'] } });
  const star = createForm(initial, schema, { cascade: [{ parent: 'province', children: ['city', 'district'] }] });
  const reversed = createForm(initial, schema, {
    cascade: [{ parent: 'province', children: ['district', 'city'] }],
  });

  assert.equal(script(chain), false); // 省有值，市/区被清空 → 校验失败
  assert.equal(script(star), false);
  assert.equal(script(reversed), false);

  for (const f of [chain, star, reversed]) {
    assert.deepEqual(f.values, { province: '浙江省', city: '', district: '' });
    assert.deepEqual(f.errors, { city: '请选择城市', district: '请选择区' });
  }

  // 同一配置跑两次，错误表完全一致（含键序）
  const runTwice = () => {
    const f1 = createForm(initial, schema, { links: { province: ['city'], city: ['district'] } });
    const f2 = createForm(initial, schema, { links: { province: ['city'], city: ['district'] } });
    script(f1);
    script(f2);
    return [f1.errors, f2.errors];
  };
  const [e1, e2] = runTwice();
  assert.deepEqual(e1, e2);
  assert.deepEqual(Object.keys(e1), ['city', 'district']);
});

test('确定性：完整场景序列的订阅快照跑两次逐拍一致', () => {
  const run = () => {
    const c = fakeClock(42);
    const f = createRegionInvoiceForm({ clock: c.now, taxIdTtlMs: 1000 });
    const snaps = [];
    f.subscribe((s) => {
      snaps.push({
        values: { ...s.values },
        errors: { ...s.errors },
        touched: [...s.touched].sort(),
      });
    });

    f.toggleInvoice(true);
    f.editTaxId(TAX_ID);
    f.blurField('taxId');
    f.selectProvince('广东省');
    f.selectCity('深圳市');
    f.selectDistrict('南山区');
    f.blurField('province');
    f.blurField('city');
    f.blurField('district');
    f.toggleInvoice(false);
    c.advance(500); // r = 0.5 < 1 → 重新勾选保留税号
    f.toggleInvoice(true);
    f.selectProvince('浙江省'); // 再次联动清空市/区
    f.validate();
    return snaps;
  };

  assert.deepEqual(run(), run());
});

test('提交门控：地区未填完不提交；完整表单提交成功', async () => {
  const f = createRegionInvoiceForm();
  f.toggleInvoice(true);
  f.editTaxId(TAX_ID);
  f.blurField('taxId');

  let called = 0;
  const blocked = await f.submit(async () => {
    called += 1;
  });
  assert.equal(blocked.ok, false);
  assert.equal(called, 0);
  assert.ok(f.errors.province && f.errors.city && f.errors.district);

  f.selectProvince('广东省');
  f.selectCity('深圳市');
  f.selectDistrict('南山区');
  f.blurField('province');
  f.blurField('city');
  f.blurField('district');

  const ok = await f.submit(async (v) => ({ ...v }));
  assert.equal(ok.ok, true);
  assert.equal(ok.value.province, '广东省');
  assert.equal(ok.value.city, '深圳市');
  assert.equal(ok.value.district, '南山区');
  assert.equal(ok.value.invoiceEnabled, true);
  assert.equal(ok.value.taxId, TAX_ID);
});

test('税号规则与来源常量导出', () => {
  assert.equal(taxIdRule(''), '请输入税号');
  assert.equal(taxIdRule('abc123'), '税号应为 15-20 位大写字母或数字');
  assert.equal(taxIdRule(TAX_ID), null);
  assert.equal(requiredRule('自定义消息')(''), '自定义消息');
  assert.equal(SOURCE_USER, 'user');
});
