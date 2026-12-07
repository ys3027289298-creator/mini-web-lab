
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  steps, canNext, back, saveStep, refillCost,
  createWizardContainer, buildDependents, affectedFields, revalidate, applyChange,
  DRAFT_TTL_MS, draftKey, shouldOfferDraft, createDraftRepo,
  foldFillEvents, windowBucket, groupByWindow,
  idempotencyKey, createIdempotentSubmitter, createIdempotentServer,
} from '../src/wizard.mjs';

test('按每步数量切分', () => {
  assert.equal(steps([1, 2, 3, 4], 2).length, 2);
});
test('最后一步不足', () => {
  assert.equal(steps([1, 2, 3], 2).pop().length, 1);
});
test('必填都填可前进', () => {
  assert.equal(canNext({ a: 1 }, [{ name: 'a', required: true }]).ok, true);
});
test('缺必填不能前进', () => {
  assert.deepEqual(canNext({}, [{ name: 'a', required: true }]).missing, ['a']);
});
test('非必填不拦', () => {
  assert.equal(canNext({}, [{ name: 'a' }]).ok, true);
});
test('空串算未填', () => {
  assert.equal(canNext({ a: '' }, [{ name: 'a', required: true }]).ok, false);
});
test('回退不清空', () => {
  assert.equal(back({ a: 1 }).cleared, false);
});
test('保存按步存', () => {
  assert.equal(saveStep({}, 1, { a: 1 })[1].a, 1);
});
test('重填开销 = 每步耗时 × 步数：4 分钟 × 8 步 = 32 分钟', () => {
  assert.equal(refillCost(8, 4), 32);
});

// ---- 问题一：状态存步内，回退重建组件即丢失 ----
test('容器在步骤切换前后是同一实例，回退保留前七步数据', () => {
  const container = createWizardContainer({ stepCount: 8 });
  const firstView = container.mountStep();
  firstView.setValue('company', '某某公司');
  for (let i = 0; i < 7; i++) container.next();
  assert.equal(container.current, 7);
  // 模拟回退：步组件卸载后重新挂载，拿到的是新视图但绑定同一容器
  const remounted = container.mountStep();
  assert.notEqual(remounted, firstView);
  container.prev();
  assert.equal(container.current, 6);
  assert.equal(remounted.getValue('company'), '某某公司');
  assert.equal(container.values.company, '某某公司');
});
test('越界跳转被拒绝且不丢状态', () => {
  const container = createWizardContainer({ stepCount: 2 });
  assert.equal(container.goTo(5), false);
  assert.equal(container.current, 0);
});

// ---- 问题二：跨步依赖，第八步改值后前七步的校验不重跑 ----
const fields = [
  { name: 'rate', validator: (v) => (v < 0 ? '费率不能为负' : '') },
  {
    name: 'amount',
    dependsOn: ['rate'],
    validator: (v, values) => (values.rate > 0 && !v ? '费率为正时金额必填' : ''),
  },
];
test('反向依赖清单：改 rate 知道要重跑 amount', () => {
  const dependents = buildDependents(fields);
  assert.deepEqual(affectedFields(dependents, 'rate'), ['amount']);
  assert.deepEqual(affectedFields(dependents, 'nobody'), []);
});
test('第八步改值，前七步依赖它的字段立刻重校验并报错', () => {
  const container = createWizardContainer({ stepCount: 8, initial: { rate: 0.1, amount: '' } });
  const dependents = buildDependents(fields);
  const errors = applyChange(container, dependents, fields, 'rate', 0.2);
  assert.equal(errors.amount, '费率为正时金额必填');
  assert.equal(container.errors.amount, '费率为正时金额必填');
});
test('依赖条件恢复后重校验通过，错误清除', () => {
  const container = createWizardContainer({ stepCount: 8, initial: { rate: 0.1, amount: '100' } });
  const dependents = buildDependents(fields);
  assert.deepEqual(applyChange(container, dependents, fields, 'rate', 0), {});
  assert.equal(container.errors.amount, undefined);
});
test('revalidate 直接调用语义', () => {
  const errs = revalidate({ rate: -1 }, fields, ['rate']);
  assert.equal(errs.rate, '费率不能为负');
});

// ---- 问题三：草稿存了但打开不提示，且 30 天有效期 ----
test('草稿更新晚于上次提交且未过期：主动给恢复入口', () => {
  const r = shouldOfferDraft({
    draft: { updatedAt: 200, values: { a: 1 } },
    lastSubmittedAt: 100,
    now: () => 250,
  });
  assert.equal(r.offer, true);
  assert.equal(r.reason, 'fresh');
});
test('草稿早于或等于上次提交：不提示，避免拿旧数据覆盖新提交', () => {
  const r = shouldOfferDraft({
    draft: { updatedAt: 100, values: {} },
    lastSubmittedAt: 100,
    now: () => 120,
  });
  assert.equal(r.offer, false);
  assert.equal(r.reason, 'older_than_submit');
});
test('草稿超过 30 天：过期不提示', () => {
  const updatedAt = 1000;
  const r = shouldOfferDraft({
    draft: { updatedAt, values: {} },
    lastSubmittedAt: 0,
    now: () => updatedAt + DRAFT_TTL_MS,
  });
  assert.equal(r.offer, false);
  assert.equal(r.reason, 'expired');
});
test('没有草稿不提示', () => {
  assert.equal(shouldOfferDraft({ draft: null }).offer, false);
});
test('草稿仓库：按 用户+材料编号 一行存储，恢复返回草稿值', async () => {
  const rows = new Map();
  const repo = createDraftRepo({
    load: (k) => rows.get(k),
    save: (k, d) => rows.set(k, d),
    now: () => 1000,
  });
  const userId = 'u1';
  const materialId = 'm1';
  await repo.put(userId, materialId, { company: '某某公司' });
  const opened = await repo.open(userId, materialId, 0);
  assert.equal(opened.offer, true);
  assert.deepEqual(opened.restore(), { company: '某某公司' });
  assert.equal(rows.size, 1);
  assert.equal(rows.get(draftKey(userId, materialId)).updatedAt, 1000);
});

// ---- 合并窗口固定，保证重放确定性 ----
test('同一份填写序列重放两次得到同一份草稿', () => {
  const events = [
    { name: 'a', value: 1 }, { name: 'b', value: 2 }, { name: 'a', value: 3 },
  ];
  const once = foldFillEvents({}, events);
  const twice = foldFillEvents({}, [...events]);
  assert.deepEqual(once, twice);
  assert.deepEqual(once, { a: 3, b: 2 });
});
test('固定窗口分桶：窗口长度和起点写死，同事件序列分桶结果一致', () => {
  const events = [
    { at: 100, name: 'a', value: 1 },
    { at: 900, name: 'a', value: 2 },
    { at: 1100, name: 'b', value: 3 },
  ];
  const opts = { windowMs: 1000, origin: 0 };
  const b1 = groupByWindow(events, opts);
  const b2 = groupByWindow(events, opts);
  assert.deepEqual([...b1.keys()], [0, 1]);
  assert.deepEqual(b1.get(0), { a: 2 });
  assert.deepEqual(b1.get(1), { b: 3 });
  assert.deepEqual(b1, b2);
  assert.equal(windowBucket(1000, opts), 1);
});

// ---- 问题四：超时重提变两份 ----
test('幂等键 = 用户 + 材料编号 + 版本', () => {
  assert.equal(idempotencyKey('u1', 'm1', 3), 'u1:m1:v3');
  assert.notEqual(idempotencyKey('u1', 'm1', 3), idempotencyKey('u1', 'm1', 4));
});
test('客户端同键重复提交：只发一次请求，第二次回放首次响应', async () => {
  let sends = 0;
  const submitter = createIdempotentSubmitter({
    send: async ({ key }) => { sends++; return { key, receipt: 'R-1' }; },
  });
  const req = { userId: 'u1', materialId: 'm1', version: 1, payload: { pages: 60 } };
  const first = await submitter.submit(req);
  const second = await submitter.submit(req);
  assert.equal(sends, 1);
  assert.equal(second.replayed, true);
  assert.deepEqual(first, { key: 'u1:m1:v1', receipt: 'R-1' });
  assert.deepEqual(second, { key: 'u1:m1:v1', receipt: 'R-1', replayed: true });
});
test('并发同键提交复用 in-flight，请求只打一次', async () => {
  let sends = 0;
  const submitter = createIdempotentSubmitter({
    send: () => new Promise((resolve) => { sends++; setTimeout(() => resolve({ ok: true }), 5); }),
  });
  const req = { userId: 'u', materialId: 'm', version: 1, payload: {} };
  const [a, b] = await Promise.all([submitter.submit(req), submitter.submit(req)]);
  assert.equal(sends, 1);
  assert.deepEqual(a, b);
});
test('版本升级后是新提交，允许再发一次', async () => {
  let sends = 0;
  const submitter = createIdempotentSubmitter({ send: async () => ({ n: ++sends }) });
  await submitter.submit({ userId: 'u', materialId: 'm', version: 1, payload: {} });
  const r = await submitter.submit({ userId: 'u', materialId: 'm', version: 2, payload: {} });
  assert.equal(sends, 2);
  assert.equal(r.n, 2);
});
test('服务端同键只执行业务一次，重复请求返回首次响应', async () => {
  const server = createIdempotentServer(async (req) => ({ receipt: `for-${req.key}` }));
  const req = { key: 'u1:m1:v1', payload: {} };
  const r1 = await server.handle(req);
  const r2 = await server.handle(req);
  assert.equal(server.callCount, 1);
  assert.deepEqual(r1, r2);
});
