
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MODERN_EVENTS, LEGACY_EVENTS,
  detectDndApi, captureFilesSync,
  isRemotePath, readTimeout, readStrategy,
  sniffType, isDisguised, chooseImplementation, planFile,
} from '../src/file-drop.mjs';

const modernHost = () => {
  const host = { __supportedEvents__: MODERN_EVENTS };
  for (const e of MODERN_EVENTS) host[`on${e}`] = null; // 浏览器里事件槽位默认存在
  return host;
};
const legacyHost = () => ({ __supportedEvents__: LEGACY_EVENTS });

// ---- 能力检测：判据是事件名支持情况，不是版本号 ----
test('现代四件套齐全走 modern', () => {
  assert.equal(detectDndApi(modernHost()), 'modern');
});
test('只有废弃旧接口走 legacy', () => {
  assert.equal(detectDndApi(legacyHost()), 'legacy');
});
test('什么都不支持返回 none，上层改挂文件选择区', () => {
  assert.equal(detectDndApi({}), 'none');
});
test('现代事件缺一件套不算 modern，能落到 legacy', () => {
  const host = modernHost();
  delete host.ondrop;
  host.__supportedEvents__ = LEGACY_EVENTS;
  assert.equal(detectDndApi(host), 'legacy');
});
test('同一份能力结果重放选择不变', () => {
  const host = legacyHost();
  assert.equal(detectDndApi(host), detectDndApi(host));
});

// ---- 句柄有效期：同步固化，await 之后读会过期 ----
test('同步段把文件固化成 blob', () => {
  const dt = { files: [{ name: 'a.png', size: 10, type: 'image/png' }] };
  const { captured, expired } = captureFilesSync(dt, { readSync: (f) => ({ __blob: f.name }) });
  assert.equal(expired, false);
  assert.equal(captured.length, 1);
  assert.deepEqual(captured[0].blob, { __blob: 'a.png' });
});
test('句柄已失效（异步回调里才读）报 expired', () => {
  const dt = { files: [{ name: 'a', size: 1, type: '' }, { name: 'b', size: 2, type: '' }] };
  const { captured, expired } = captureFilesSync(dt, {
    readSync: (f) => { if (f.name === 'b') throw new Error('handle released'); return {}; },
  });
  assert.equal(expired, true);
  assert.equal(captured.length, 1); // 已固化的不丢
});
test('没有同步读取器不伪装成功', () => {
  assert.deepEqual(captureFilesSync({ files: [] }), { captured: [], expired: false });
});

// ---- 来源相关超时：看路径形态，不看大小 ----
test('UNC 网络路径判远程', () => {
  assert.equal(isRemotePath('\\\\nas01\\share\\doc.pdf'), true);
});
test('长路径 UNC 也算远程', () => {
  assert.equal(isRemotePath('\\\\?\\UNC\\nas01\\share\\f'), true);
});
test('挂载点和协议形态判远程', () => {
  for (const p of ['/mnt/nfs/f', '/Volumes/share/f', 'smb://host/f', 'nfs://host/f']) {
    assert.equal(isRemotePath(p), true, p);
  }
});
test('本地路径判本地', () => {
  for (const p of ['/home/ys/f', 'C:\\Users\\me\\f', './rel/f', '']) {
    assert.equal(isRemotePath(p), false, p);
  }
});
test('远程长超时、本地短超时，数值与默认策略一致', () => {
  assert.equal(readTimeout('\\\\nas\\s\\f'), 60_000);
  assert.equal(readTimeout('/home/ys/f'), 5_000);
});
test('超时只由来源决定：本地大文件不抬超时', () => {
  assert.equal(readTimeout('/local/huge.bin'), readTimeout('/local/tiny.txt'));
});

// ---- 内存 vs 流式：按大小 ----
test('小文件整读进内存', () => {
  assert.equal(readStrategy(1024), 'memory');
});
test('超阈值走流式，交给上层处理背压', () => {
  assert.equal(readStrategy(100 * 1024 * 1024), 'stream');
});
test('边界值含在内存档', () => {
  assert.equal(readStrategy(50 * 1024 * 1024), 'memory');
  assert.equal(readStrategy(50 * 1024 * 1024 + 1), 'stream');
});

// ---- 类型嗅探：魔数为准，扩展名只是兜底 ----
const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a];
const PDF_HEAD = [0x25, 0x50, 0x44, 0x46, 0x2d];
test('魔数认出 png，与文件名无关', () => {
  assert.equal(sniffType(PNG_HEAD, 'actually.txt'), 'image/png');
});
test('嗅不出来才推断扩展名', () => {
  assert.equal(sniffType([0, 1, 2, 3], 'data.csv'), 'inferred:csv');
  assert.equal(sniffType([0, 1, 2, 3]), 'unknown');
});
test('改扩展名的伪装文件能识破', () => {
  // PDF 内容改名 .png：只看扩展名就会当图片处理且用户无感
  assert.equal(isDisguised(PDF_HEAD, 'fake.png'), true);
});
test('名实相符不算伪装', () => {
  assert.equal(isDisguised(PNG_HEAD, 'real.png'), false);
});
test('嗅不出来的类型不武断判伪装', () => {
  assert.equal(isDisguised([9, 9, 9], 'x.png'), false);
});

// ---- 两套实现按成功率与步骤数排序 ----
test('成功率高的拖放方案排在前', () => {
  const ranked = chooseImplementation([
    { name: 'picker', successRate: 0.99, steps: 2 },
    { name: 'drag', successRate: 0.92, steps: 1 },
  ]);
  assert.equal(ranked[0].name, 'picker'); // 0.99*100-4=95 > 0.92*100-2=90
});
test('同分时按名字排序，保证可重放', () => {
  const a = { name: 'drag', successRate: 0.9, steps: 1 };
  const b = { name: 'picker', successRate: 0.9, steps: 1 };
  assert.equal(chooseImplementation([b, a])[0].name, 'drag');
  assert.equal(chooseImplementation([a, b])[0].name, 'drag');
});

// ---- 整批计划：三个结论固定 + 重放两次完全一致 ----
const batch = [
  { path: '\\\\nas\\share\\big.zip', size: 80 * 1024 * 1024, headBytes: [0x50, 0x4b, 3, 4], name: 'big.zip' },
  { path: '/home/ys/photo.png', size: 2048, headBytes: PNG_HEAD, name: 'photo.png' },
  { path: '/home/ys/fake.png', size: 4096, headBytes: PDF_HEAD, name: 'fake.png' },
];

test('远程大文件：远程超时 + 流式', () => {
  const p = planFile(batch[0]);
  assert.deepEqual(p, {
    source: 'remote', timeoutMs: 60_000, strategy: 'stream',
    type: 'application/zip', disguised: false,
  });
});
test('本地小图：本地超时 + 内存', () => {
  const p = planFile(batch[1]);
  assert.equal(p.source, 'local');
  assert.equal(p.timeoutMs, 5_000);
  assert.equal(p.strategy, 'memory');
  assert.equal(p.type, 'image/png');
});
test('伪装文件在计划里被标出', () => {
  assert.equal(planFile(batch[2]).disguised, true);
});
test('同一批拖入重放两次给出同样的结果', () => {
  const run1 = batch.map((f) => planFile(f));
  const run2 = batch.map((f) => planFile(f));
  assert.deepEqual(run1, run2);
});
test('三个核心结论相对基线偏差为零（远小于两成容差）', () => {
  const baseline = { api: detectDndApi(modernHost()), localTimeout: readTimeout('/x'), remoteTimeout: readTimeout('\\\\h\\s\\x') };
  const again = { api: detectDndApi(modernHost()), localTimeout: readTimeout('/x'), remoteTimeout: readTimeout('\\\\h\\s\\x') };
  assert.deepEqual(again, baseline);
  assert.ok(Math.abs(again.remoteTimeout - 60_000) / 60_000 <= 0.2);
  assert.ok(Math.abs(again.localTimeout - 5_000) / 5_000 <= 0.2);
});
