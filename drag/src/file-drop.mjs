
// 文件拖拽上传：能力检测选接口、同步固化句柄、来源超时、内存/流式取舍、类型嗅探、方案排序
// 全部为纯函数，浏览器环境通过参数注入，便于 node --test 自检。

// 现代 HTML5 拖放：dataTransfer.files 在 drop 时可用
export const MODERN_EVENTS = ['dragenter', 'dragover', 'dragleave', 'drop'];
// 老浏览器走的已废弃接口（如老版 WebKit 的 dragAndDrop / 早期 IE dataTransfer 形态）
export const LEGACY_EVENTS = ['draggesture', 'dragdrop', 'dragexit'];

// 1) 用哪套接口由运行时能力探测结果决定。
//    探测项 = 目标浏览器实际支持的事件名（在元素上查 onxxx 处理器槽位），不按版本号硬编码。
//    返回 modern / legacy / none；同一份能力结果重放必须得到同一个选择。
export function detectDndApi(host = {}) {
  const supports = (name) => {
    const slot = `on${name}`;
    // 事件槽位存在，或 addEventListener 明确登记过该事件，都算支持
    return slot in host || (host.__supportedEvents__?.includes(name) ?? false);
  };
  const modern = MODERN_EVENTS.every(supports);
  if (modern) return 'modern';
  const legacy = LEGACY_EVENTS.some(supports);
  if (legacy) return 'legacy';
  return 'none';
}

// 2) 句柄有效期：拖放事件处理函数一旦进入 await，文件句柄可能已被浏览器释放。
//    必须在事件回调的同步执行段把每个文件固化为 Blob（或拿到持久句柄），之后再异步处理。
//    readSync 由调用方提供：它在当前同步任务内把 File 读成 Blob/ArrayBuffer。
export function captureFilesSync(dataTransfer, { readSync, now = () => Date.now() } = {}) {
  const files = dataTransfer?.files;
  if (!files || typeof readSync !== 'function') return { captured: [], expired: false };
  const captured = [];
  for (const file of files) {
    try {
      const blob = readSync(file); // 同步读，离开这一轮事件循环前完成
      captured.push({
        name: file.name,
        size: file.size,
        mime: file.type || '',
        blob,
        capturedAt: now(),
      });
    } catch {
      // 句柄已失效（异步回调里才来读就会走到这）：标记过期让上层改用持久句柄或提示重试
      return { captured, expired: true };
    }
  }
  return { captured, expired: false };
}

// 3) 来源相关超时：判断依据是路径形态，不是文件大小。
//    网络驱动器（UNC \\server\share、映射盘 \\?\UNC、常见挂载点 /mnt、smb://、nfs://、file:// 远程主机）
//    每次读都走网络，按本地盘速度设超时必然时快时慢、慢时超时。
const REMOTE_PATH_PATTERNS = [
  /^\\\\[^\\]+\\/, // UNC: \\server\share\...
  /^\\\\\?\\UNC\\/i, // 长路径 UNC: \\?\UNC\server\share
  /^smb:\/\//i,
  /^nfs:\/\//i,
  /^\/mnt\//, // WSL/挂载的远程盘
  /^\/Volumes\//, // macOS 挂载点（网络卷常见落点）
  /^file:\/\/([^/])+/i, // file:// 后带主机名而非 localhost
];

export function isRemotePath(path) {
  const p = String(path ?? '');
  if (!p) return false;
  return REMOTE_PATH_PATTERNS.some((re) => re.test(p));
}

// 按来源选超时：远程给长超时（网络往返），本地用短超时；大小不参与判断。
export function readTimeout(path, { localMs = 5_000, remoteMs = 60_000 } = {}) {
  return isRemotePath(path) ? remoteMs : localMs;
}

// 4) 内存 vs 流式：按文件大小定，不按类型/扩展名。
//    小文件整读进内存，后续处理快；大文件流式读省内存，但调用方要处理背压。
export function readStrategy(size, { memoryLimit = 50 * 1024 * 1024 } = {}) {
  return size <= memoryLimit ? 'memory' : 'stream';
}

// 5) 类型判断不能只看扩展名——改个扩展名就换分类，用户还看不出来。
//    用文件头魔数嗅探真实类型，扩展名只作兜底。
const MAGIC = [
  { type: 'image/png', bytes: [0x89, 0x50, 0x4e, 0x47] },
  { type: 'image/jpeg', bytes: [0xff, 0xd8, 0xff] },
  { type: 'image/gif', bytes: [0x47, 0x49, 0x46, 0x38] },
  { type: 'application/pdf', bytes: [0x25, 0x50, 0x44, 0x46] }, // %PDF
  { type: 'application/zip', bytes: [0x50, 0x4b, 0x03, 0x04] }, // docx/xlsx/jar 同属 zip 容器
  { type: 'application/gzip', bytes: [0x1f, 0x8b] },
];

export function sniffType(headBytes, declaredName = '') {
  const head = headBytes ?? [];
  for (const { type, bytes } of MAGIC) {
    if (bytes.length <= head.length && bytes.every((b, i) => head[i] === b)) return type;
  }
  // 嗅不出来才退回扩展名，且明确标注是推断而非确认
  const ext = String(declaredName).split('.').pop()?.toLowerCase() ?? '';
  return ext ? `inferred:${ext}` : 'unknown';
}

// 扩展名与真实类型不一致即判定为伪装（例如 .png 头其实是 PDF）
export function isDisguised(headBytes, declaredName) {
  const real = sniffType(headBytes, declaredName);
  const ext = String(declaredName).split('.').pop()?.toLowerCase() ?? '';
  if (!ext || real.startsWith('inferred:') || real === 'unknown') return false;
  const extType = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
    pdf: 'application/pdf', zip: 'application/zip', docx: 'application/zip',
    xlsx: 'application/zip', gz: 'application/gzip',
  }[ext];
  return Boolean(extType) && extType !== real;
}

// 6) 两套实现对照，按「成功率 + 操作步骤数」排序选一个。
//    A 拖放接口：体验好但兼容复杂，老浏览器成功率低；B 透明文件选择区：简单但要多点两下。
//    评分：成功率越高越好、步骤越少越好；成功率权重高于一步点击的差异。
//    tie 时按名字排序，保证同指标重放两次选同一个。
export function chooseImplementation(options) {
  return [...options]
    .map((o) => ({ ...o, score: o.successRate * 100 - o.steps * 2 }))
    .sort((a, b) => (b.score - a.score) || a.name.localeCompare(b.name));
}

// 7) 单文件的完整读取决策：把前面的结论合成一个确定性计划。
//    同批拖入重放两次，入参相同则计划完全相同（无随机、无版本号分支）。
export function planFile({ path, size, headBytes, name }, opts = {}) {
  return {
    source: isRemotePath(path) ? 'remote' : 'local',
    timeoutMs: readTimeout(path, opts),
    strategy: readStrategy(size, opts),
    type: sniffType(headBytes, name),
    disguised: isDisguised(headBytes, name),
  };
}
