// Worker 侧消息内核（与运行环境无关）：持有目录、执行分片/全量模糊匹配、
// 响应序号、协作式取消。不引用任何 DOM API——Worker 里碰 document 会直接抛错，
// 渲染永远回主线程做。
import { scoreCandidate, rankHits } from './fuzzy.mjs';
import { decodeCatalogBuffer } from './catalog.mjs';

// 每扫这么多条记录检查一次取消标志并让出事件循环，
// 保证 cancel 消息能在一个分片粒度内被处理（取消上界 ≈ 该块扫描耗时）。
export const ABORT_CHUNK_RECORDS = 2000;

const yieldToEventLoop = () => new Promise((resolve) => setImmediate(resolve));

/**
 * 在已解码目录上做分块异步扫描。
 * shouldCancel() 返回 true 时在当前块边界停止，返回 cancelled:true。
 */
export async function scanIndexAsync(index, query, {
  limit = 20,
  shouldCancel = () => false,
  chunkSize = ABORT_CHUNK_RECORDS,
  yieldFn = yieldToEventLoop,
} = {}) {
  const records = index.records;
  const hits = [];
  let scanned = 0;
  for (let start = 0; start < records.length; start += chunkSize) {
    const end = Math.min(records.length, start + chunkSize);
    for (let i = start; i < end; i++) {
      const r = records[i];
      const s = scoreCandidate(r, query);
      if (s.ok) {
        hits.push({ id: r.id, index: i, score: s.score, title: r.title, category: r.category, tags: r.tags });
      }
    }
    scanned = end;
    if (shouldCancel()) return { results: rankHits(hits, limit), scanned, cancelled: true };
    // 让出一个事件循环轮次：期间到达的 cancel 消息可以置位取消令牌。
    await yieldFn();
  }
  return { results: rankHits(hits, limit), scanned, cancelled: false };
}

/**
 * 装配 Worker 消息处理。transport 形状：
 *   post(message, transferList?) / onMessage(handler)
 * Node worker_threads 与浏览器 Worker 各提供一个薄适配（见 search.worker.mjs）。
 */
export function createSearchWorker(transport) {
  let index = null;
  // seq -> { cancelled }
  const tokens = new Map();

  function reply(message, transfer) {
    transport.post(message, transfer);
  }

  async function handleQuery(msg) {
    const { seq, q, limit = 20 } = msg;
    const token = { cancelled: false };
    tokens.set(seq, token);
    const started = performance.now();
    try {
      if (!index) throw new Error('catalog-not-initialized');
      const out = await scanIndexAsync(index, q, {
        limit,
        shouldCancel: () => token.cancelled,
      });
      const ms = performance.now() - started;
      if (out.cancelled) {
        reply({ type: 'cancelled', seq, scanned: out.scanned, ms });
      } else {
        // 结果只回可序列化的纯数据；ArrayBuffer 不回传（结果只有 top-K 小对象）。
        reply({ type: 'result', seq, q, results: out.results, scanned: out.scanned, ms });
      }
    } catch (err) {
      reply({ type: 'error', seq, message: String(err?.message ?? err) });
    } finally {
      tokens.delete(seq);
    }
  }

  transport.onMessage((data) => {
    if (!data || typeof data !== 'object') return;
    if (data.type === 'init') {
      try {
        const records = decodeCatalogBuffer(data.buffer, { stride: data.stride, count: data.count });
        index = { records, stride: data.stride, count: data.count };
        reply({ type: 'ready', count: records.length, bytes: data.buffer?.byteLength ?? 0 });
      } catch (err) {
        reply({ type: 'error', seq: 0, message: `init-failed: ${String(err?.message ?? err)}` });
      }
      return;
    }
    if (data.type === 'query') {
      void handleQuery(data);
      return;
    }
    if (data.type === 'cancel') {
      const token = tokens.get(data.seq);
      if (token) token.cancelled = true;
      return;
    }
  });

  return {
    // 测试辅助：直接取当前索引（一般不用）
    getIndex: () => index,
    tokens,
  };
}
