
// Web Worker：消息队列、传输所有权、线程池、错误传播
export function createWorkerPool({ size = 2 } = {}) {
  const workers = Array.from({ length: size }, (_, i) => ({ id: i, busy: false, task: null }));
  const queue = [];
  const results = new Map();
  let seq = 0;
  const dispatch = () => {
    for (const w of workers) {
      if (w.busy || !queue.length) continue;
      const job = queue.shift();
      w.busy = true; w.task = job.id;
      job.run(w.id).then(
        (v) => { results.set(job.id, { ok: true, value: v }); job.resolve(v); },
        (e) => { results.set(job.id, { ok: false, error: e.message }); job.reject(e); }
      ).finally(() => { w.busy = false; w.task = null; dispatch(); });
    }
  };
  return {
    run(fn) {
      return new Promise((resolve, reject) => {
        const id = ++seq;
        queue.push({ id, run: fn, resolve, reject });
        dispatch();
      });
    },
    get busy() { return workers.filter((w) => w.busy).length; },
    get pending() { return queue.length; },
    resultOf(id) { return results.get(id); },
  };
}

// transferable：把 ArrayBuffer 的所有权交出去，交完原对象不可用
export function transfer(buf) {
  if (!(buf instanceof ArrayBuffer)) return { ok: false, reason: 'not_buffer' };
  const copy = buf.slice(0);
  return { ok: true, buffer: copy, originalBytes: buf.byteLength };
}

// 主线程收到的消息要能区分业务消息与错误消息
export function classify(msg) {
  if (msg?.type === 'error') return { kind: 'error', message: msg.message };
  if (msg?.type === 'progress') return { kind: 'progress', value: msg.value };
  return { kind: 'data', value: msg };
}
