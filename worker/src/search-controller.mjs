// 搜索控制器（主线程）：把「自适应防抖会话 + Worker 协议客户端 + 渲染 sink」接起来。
// 支持两种线程模型：
//   serial   —— 单个 Worker 持有整目录，查询串行（配合序号丢弃 + 协作取消）
//   sharded  —— S 个 Worker 各持一个记录分片，查询扇出后在主线程合并重排
// 控制器本身不做模糊匹配、不碰 Worker 内部；渲染通过 render 注入或 DOM 容器在主线程完成。

import { createSearchSession } from './search-session.mjs';
import { createWorkerClient, createNodeWorkerTransport } from './worker-client.mjs';
import { mergeShardResults } from './fuzzy.mjs';
import { renderResultsToContainer } from './dom-render.mjs';

export async function createSearchController(options = {}) {
  const {
    mode = 'serial',
    catalog = null, // serial: { buffer, stride, count }（buffer 会被转移）
    shards = null, // sharded: [{ index, start, end, count, buffer, stride }]
    limit = 20,
    debounceMs,
    createTransport = createNodeWorkerTransport,
    render = null,
    container = null,
    timers = null, // { setTimeout, clearTimeout } 注入虚拟时钟
    now = null,
    onEvent = null,
  } = options;

  if (mode === 'serial' && !catalog) throw new Error('serial 模式需要 catalog={buffer,stride,count}');
  if (mode === 'sharded' && (!Array.isArray(shards) || shards.length === 0)) {
    throw new Error('sharded 模式需要非空 shards 数组');
  }

  const endpoints = []; // { client, shardIndex }
  if (mode === 'serial') {
    const transport = await createTransport();
    const client = createWorkerClient(transport, { onEvent });
    await client.init(catalog);
    endpoints.push({ client, shardIndex: -1 });
  } else {
    for (let i = 0; i < shards.length; i++) {
      const transport = await createTransport();
      const client = createWorkerClient(transport, { onEvent });
      await client.init(shards[i]);
      endpoints.push({ client, shardIndex: i });
    }
  }

  const stats = { queries: 0, rendered: 0, dropped: 0, cancelGenerations: 0, fanoutShards: mode === 'sharded' ? shards.length : 1 };

  const session = createSearchSession({
    ...(debounceMs != null ? { waitMs: debounceMs } : {}),
    ...(timers ? { setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout } : {}),
    ...(now ? { now } : {}),
    execute: async ({ seq, q }) => {
      stats.queries += 1;
      if (mode === 'serial') {
        const out = await endpoints[0].client.query({ seq, q, limit });
        return out.results;
      }
      const parts = await Promise.all(
        endpoints.map(({ client }) =>
          client
            .query({ seq, q, limit })
            .then((out) => out.results)
            .catch(() => []),
        ),
      );
      return mergeShardResults(parts, limit);
    },
    onCancelGeneration: (prevSeq) => {
      stats.cancelGenerations += 1;
      for (const { client } of endpoints) client.cancel(prevSeq);
    },
    render: ({ seq, q, results }) => {
      stats.rendered += 1;
      if (render) {
        render(results, { seq, q });
      } else if (container) {
        renderResultsToContainer(container, results, { query: q });
      }
    },
    onDrop: () => {
      stats.dropped += 1;
    },
  });

  return {
    mode,
    stats,
    session,
    // 一次按键（生产里由 input 事件调用）；at 可注入时间戳用于标定击键间隔。
    input(q, at) {
      return session.input(q, at);
    },
    // 跳过防抖立即执行（测试/回放）。
    flush() {
      return session.flush();
    },
    async destroy() {
      session.destroy();
      await Promise.all(endpoints.map((e) => e.client.terminate()));
    },
  };
}
