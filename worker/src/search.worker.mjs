// Worker 入口：同一份内核接到 Node worker_threads 或浏览器 Worker 的消息通道。
// 本文件只做环境适配，不含任何业务逻辑；浏览器打包时也可直接用 new Worker(new URL(...))。
import { createSearchWorker } from './search-worker-core.mjs';

const isNode = typeof globalThis.process !== 'undefined' && globalThis.process.versions?.node;

if (isNode) {
  const { parentPort } = await import('node:worker_threads');
  createSearchWorker({
    post: (message, transferList) => parentPort.postMessage(message, transferList ?? []),
    onMessage: (handler) => parentPort.on('message', handler),
  });
} else {
  const scope = globalThis.self;
  createSearchWorker({
    post: (message, transferList) => scope.postMessage(message, transferList ?? []),
    onMessage: (handler) => {
      scope.onmessage = (event) => handler(event.data);
    },
  });
}
