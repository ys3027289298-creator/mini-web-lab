
// 请求封装：超时、取消、重试、并发限制、去重
export function createClient({ fetchImpl, timeoutMs = 1000, retries = 0, concurrency = 2 } = {}) {
  const inflight = new Map();
  const queue = [];
  let running = 0;
  const runNext = () => {
    if (running >= concurrency || !queue.length) return;
    running++;
    const job = queue.shift();
    job.fn().then(job.resolve, job.reject).finally(() => { running--; runNext(); });
  };
  const schedule = (fn) => new Promise((resolve, reject) => { queue.push({ fn, resolve, reject }); runNext(); });
  return {
    async request(key, fn) {
      if (inflight.has(key)) return inflight.get(key);
      const task = schedule(async () => {
        let last;
        for (let i = 0; i <= retries; i++) {
          const ac = new AbortController();
          const timer = setTimeout(() => ac.abort(new Error('timeout')), timeoutMs);
          try {
            const r = await fn({ signal: ac.signal });
            clearTimeout(timer);
            return r;
          } catch (err) {
            clearTimeout(timer); last = err;
            if (err.name === 'AbortError' || i === retries) throw err;
          }
        }
        throw last;
      }).finally(() => inflight.delete(key));
      inflight.set(key, task);
      return task;
    },
    get inflightCount() { return inflight.size; },
    get queueLength() { return queue.length; },
    get running() { return running; },
  };
}
