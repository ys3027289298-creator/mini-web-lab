// 主线程渲染 sink：Worker 只回纯数据，DOM 操作一律在主线程这里做。
// 反例（题面明确）：在 Worker 里访问 document 会直接抛 ReferenceError，
// 因为 Worker 全局没有 DOM。本模块只允许被主线程侧的控制器调用。

export function renderResultsToContainer(container, results, { query = '', doc } = {}) {
  const documentRef = doc ?? (typeof globalThis.document !== 'undefined' ? globalThis.document : null);
  if (!documentRef || !container) {
    throw new Error('renderResultsToContainer: DOM 渲染只能在主线程进行（Worker 中没有 document）');
  }
  // 复用容器：清空旧结果再挂载新列表，避免旧结果残留。
  if (typeof container.replaceChildren === 'function') {
    container.replaceChildren();
  } else {
    container.textContent = '';
  }
  const list = documentRef.createElement('ul');
  list.className = 'search-results';
  list.dataset.query = query;
  for (const hit of results) {
    const li = documentRef.createElement('li');
    li.className = 'search-result-item';
    li.dataset.id = String(hit.id);
    const title = documentRef.createElement('span');
    title.className = 'search-result-title';
    title.textContent = hit.title; // textContent 而非 innerHTML：候选数据不参与 HTML 解析
    const meta = documentRef.createElement('span');
    meta.className = 'search-result-meta';
    meta.textContent = `${hit.category ?? ''} · ${Array.isArray(hit.tags) ? hit.tags.join('/') : ''}`;
    li.append(title, meta);
    list.append(li);
  }
  container.append(list);
  return list;
}
