// 五万条候选目录：确定性数据生成 + 定长跨步二进制打包 + 传输方式决策。
// 目录只生成一次；打包后的 ArrayBuffer 一次性传给 Worker 并由 Worker 持有，
// 之后每次查询只传查询字符串，不再复制目录。

// 固定种子的确定性 PRNG：同一份代码任意机器/任意次运行生成完全相同的目录，
// 这是「同一串按键重放两次结果相同」的数据基础。
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const CATALOG_SEED = 0x20261203;
export const RECORD_COUNT = 50_000;

// 定长跨步布局（小端 DataView）。每条记录 128 字节，公式「单条字节数 × 记录数」
// 因此是精确的乘法，分片也可以按记录区间直接切字节区间。
export const STRIDE = 128;
export const OFF_ID = 0; // u32
export const OFF_TITLE = 4; // UTF-8 槽 64B（最长标题 < 56B）
export const TITLE_SLOT = 64;
export const OFF_CATEGORY = 68; // UTF-8 槽 16B
export const CATEGORY_SLOT = 16;
export const OFF_TAGS = 84; // UTF-8 槽 24B（两个短标签逗号连接）
export const TAGS_SLOT = 24;
export const OFF_ALIAS = 108; // UTF-8 槽 20B（英文检索别名）
export const ALIAS_SLOT = 20;
// 108 + 20 = 128 = STRIDE

// 传输决策阈值（字节）。载荷 >= 阈值时走 Transferable 所有权转移，
// 否则结构化克隆即可（小缓冲克隆成本低于转移/分离的管理开销）。
// 取 1 MiB 为工程切点：远高于消息头/IPC 固定开销，又远小于本目录 6.10 MiB。
export const TRANSFER_THRESHOLD_BYTES = 1 << 20;

const BRANDS = ['青禾', '北辰', '南屿', '墨白', '云栖', '岩野', '星枢', '鹿鸣', '松烟', '观澜', '拾光', '沐风'];

// [中文名, 分类, 英文别名]：别名让英文按键序列（如 mechanical）也有确定性命中面。
const ITEMS = [
  ['机械键盘', '数码', 'mechanical-keyboard'],
  ['无线鼠标', '数码', 'wireless-mouse'],
  ['降噪耳机', '数码', 'anc-headphone'],
  ['便携显示器', '数码', 'portable-monitor'],
  ['人体工学椅', '办公', 'ergonomic-chair'],
  ['智能手表', '数码', 'smart-watch'],
  ['电动牙刷', '家电', 'electric-toothbrush'],
  ['咖啡机', '家电', 'coffee-machine'],
  ['空气净化器', '家电', 'air-purifier'],
  ['投影仪', '数码', 'projector'],
  ['固态硬盘', '数码', 'ssd-drive'],
  ['笔记本支架', '办公', 'laptop-stand'],
  ['高清摄像头', '数码', 'webcam-hd'],
  ['护眼台灯', '家居', 'desk-lamp'],
  ['蓝牙音箱', '数码', 'bt-speaker'],
  ['千兆路由器', '数码', 'wifi-router'],
  ['充电宝', '数码', 'power-bank'],
  ['数据线', '数码', 'usb-cable'],
  ['保温杯', '家居', 'thermos-cup'],
  ['行李箱', '家居', 'luggage-case'],
];

const TAG_POOL = ['新品', '热销', '静音', '长续航', '蓝牙', '快充', '轻薄', '防水', '旗舰', '性价比', '联名', '限定'];

/**
 * 生成固定的 50k 条候选。分布由种子决定，不含任何随机入口参数以外的不确定性。
 */
export function buildCatalog({ count = RECORD_COUNT, seed = CATALOG_SEED } = {}) {
  const rnd = mulberry32(seed);
  const records = new Array(count);
  for (let i = 0; i < count; i++) {
    const brand = BRANDS[Math.floor(rnd() * BRANDS.length)];
    const [noun, category, alias] = ITEMS[Math.floor(rnd() * ITEMS.length)];
    const model = 100 + Math.floor(rnd() * 900);
    const title = `${brand}${noun} ${model} 型`;
    const t1 = TAG_POOL[Math.floor(rnd() * TAG_POOL.length)];
    let t2 = TAG_POOL[Math.floor(rnd() * TAG_POOL.length)];
    if (t2 === t1) t2 = TAG_POOL[(TAG_POOL.indexOf(t1) + 1 + Math.floor(rnd() * (TAG_POOL.length - 1))) % TAG_POOL.length];
    records[i] = {
      id: i,
      title,
      category,
      tags: [t1, t2],
      alias,
    };
  }
  return records;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');

function writeSlot(u8, off, slot, text) {
  const bytes = encoder.encode(String(text ?? ''));
  if (bytes.length > slot) {
    // 槽位设计保证规范数据不溢出；溢出时截断而不是越界写。
    u8.set(bytes.subarray(0, slot), off);
  } else {
    u8.set(bytes, off);
  }
}

function readSlot(u8, off, slot) {
  let end = off;
  const limit = off + slot;
  while (end < limit && u8[end] !== 0) end++;
  return decoder.decode(u8.subarray(off, end));
}

/**
 * 把候选目录编码成一块定长跨步 ArrayBuffer（长度 count*STRIDE）。
 * 这就是要一次性传给 Worker 的载荷；传输决策只看它的字节数。
 */
export function encodeCatalogBuffer(records, { stride = STRIDE } = {}) {
  const buffer = new ArrayBuffer(records.length * stride);
  const dv = new DataView(buffer);
  const u8 = new Uint8Array(buffer);
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const base = i * stride;
    dv.setUint32(base + OFF_ID, r.id, true);
    writeSlot(u8, base + OFF_TITLE, TITLE_SLOT, r.title);
    writeSlot(u8, base + OFF_CATEGORY, CATEGORY_SLOT, r.category);
    writeSlot(u8, base + OFF_TAGS, TAGS_SLOT, r.tags.join(','));
    writeSlot(u8, base + OFF_ALIAS, ALIAS_SLOT, r.alias);
  }
  return buffer;
}

/** 解码整块目录（Worker 初始化时做一次，之后查询只碰内存索引）。 */
export function decodeCatalogBuffer(buffer, { stride = STRIDE, count } = {}) {
  const dv = new DataView(buffer);
  const u8 = new Uint8Array(buffer);
  const n = count ?? Math.floor(buffer.byteLength / stride);
  const records = new Array(n);
  for (let i = 0; i < n; i++) {
    const base = i * stride;
    records[i] = {
      id: dv.getUint32(base + OFF_ID, true),
      title: readSlot(u8, base + OFF_TITLE, TITLE_SLOT),
      category: readSlot(u8, base + OFF_CATEGORY, CATEGORY_SLOT),
      tags: readSlot(u8, base + OFF_TAGS, TAGS_SLOT).split(',').filter(Boolean),
      alias: readSlot(u8, base + OFF_ALIAS, ALIAS_SLOT),
    };
  }
  return records;
}

/**
 * 传输代价公式与决策：
 *   payloadBytes = bytesPerRecord × recordCount
 * payloadBytes >= thresholdBytes → 'transfer'（Transferable 所有权转移，零序列化）
 * 否则 → 'clone'（结构化克隆，按数据量序列化/反序列化）。
 */
export function transferPlan({
  count = RECORD_COUNT,
  bytesPerRecord = STRIDE,
  thresholdBytes = TRANSFER_THRESHOLD_BYTES,
} = {}) {
  const payloadBytes = count * bytesPerRecord;
  const mode = payloadBytes >= thresholdBytes ? 'transfer' : 'clone';
  return {
    count,
    bytesPerRecord,
    payloadBytes,
    payloadMiB: payloadBytes / (1024 * 1024),
    thresholdBytes,
    thresholdMiB: thresholdBytes / (1024 * 1024),
    ratioOverThreshold: payloadBytes / thresholdBytes,
    mode,
  };
}

/**
 * 按记录区间把目录切成 S 个分片缓冲，每个分片是独立 ArrayBuffer，
 * 可分别 transfer 给一个分片 Worker——总载荷仍是 N×STRIDE，
 * 每个字节的所有权只转移一次，不存在「整目录克隆 S 份」。
 */
export function encodeShards(records, shardCount, { stride = STRIDE } = {}) {
  const n = records.length;
  const shards = [];
  for (let s = 0; s < shardCount; s++) {
    const start = Math.floor((s * n) / shardCount);
    const end = Math.floor(((s + 1) * n) / shardCount);
    const part = records.slice(start, end);
    const buffer = encodeCatalogBuffer(part, { stride });
    shards.push({ index: s, start, end, count: end - start, buffer, stride });
  }
  return shards;
}
