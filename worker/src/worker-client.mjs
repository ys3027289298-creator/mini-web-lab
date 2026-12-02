// 主线程侧的 Worker 协议客户端：init 传输目录、按序号发查询、收结果、发取消。
// 传输层可注入：生产用 node:worker_threads 的真实 Worker，测试用内存假传输。

export function createWorkerClient(transport, { onEvent } = {}) {
  const pending = new Map(); // seq -> { resolve, reject, kind }
  let readyResolve;
  let readyReject;
  const ready = new Promise((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  let readyDone = false;
  const stats = { messagesIn: 0, results: 0, cancelled: 0, errors: 0 };

  transport.onMessage((msg) => {
    if (!msg || typeof msg !== 'object') return;
    stats.messagesIn++;
    if (msg.type === 'ready' && !readyDone) {
      readyDone = true;
      readyResolve(msg);
      return;
    }
    const waiter = pending.get(msg.seq);
    if (!waiter) {
      onEvent?.({ kind: 'orphan', msg });
      return;
    }
    pending.delete(msg.seq);
    if (msg.type === 'result') {
      stats.results++;
      waiter.resolve({ results: msg.results, ms: msg.ms, scanned: msg.scanned, cancelled: false });
    } else if (msg.type === 'cancelled') {
      stats.cancelled++;
      waiter.resolve({ results: [], ms: msg.ms, scanned: msg.scanned, cancelled: true });
    } else if (msg.type === 'error') {
      stats.errors++;
      waiter.reject(new Error(msg.message || 'worker error'));
    }
  });

  return {
    ready,
    stats,
    // catalog: { buffer, stride, count }；buffer 会放进 transfer 列表（所有权转移）。
    async init(catalog) {
      transport.post(
        { type: 'init', stride: catalog.stride, count: catalog.count, buffer: catalog.buffer },
        [catalog.buffer],
      );
      return ready;
    },
    query({ seq, q, limit = 20 }) {
      return new Promise((resolve, reject) => {
        pending.set(seq, { resolve, reject });
        transport.post({ type: 'query', seq, q, limit });
      });
    },
    cancel(seq) {
      transport.post({ type: 'cancel', seq });
    },
    async terminate() {
      pending.clear();
      if (typeof transport.terminate === 'function') await transport.terminate();
    },
  };
}

// Node 真实 Worker 传输（动态 import node:worker_threads，保证本模块在浏览器打包时不被 Node 内置模块拖入）。
export async function createNodeWorkerTransport(workerUrl = new URL('./search.worker.mjs', import.meta.url)) {
  const { Worker } = await import('node:worker_threads');
  const worker = new Worker(workerUrl, { type: 'module' });
  let handler = null;
  worker.on('message', (msg) => handler?.(msg));
  worker.on('error', (err) => handler?.({ type: 'error', seq: 0, message: `worker-thread: ${err.message}` }));
  return {
    worker,
    post(message, transferList = []) {
      worker.postMessage(message, transferList);
    },
    onMessage(h) {
      handler = h;
    },
    terminate() {
      return worker.terminate();
    },
  };
}

// 内存假传输：测试里直接驱动 Worker 内核（createSearchWorker）或手工投递消息，
// 用于确定性地制造乱序、延迟、取消。
export function createInMemoryTransport() {
  let handler = null;
  const sent = [];
  return {
    sent,
    post(message) {
      sent.push(message);
    },
    onMessage(h) {
      handler = h;
    },
    // 测试驱动：模拟 Worker 回消息
    deliver(message) {
      handler?.(message);
    },
    terminate() {},
  };
}
