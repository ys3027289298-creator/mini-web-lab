
// 数据表格：列固定、排序、选择、分组
export function sortRows(rows, key, dir = 'asc') {
  const sign = dir === 'desc' ? -1 : 1;
  return [...rows].sort((a, b) => {
    const x = a[key], y = b[key];
    if (x === y) return 0;
    if (x === null || x === undefined) return 1;
    if (y === null || y === undefined) return -1;
    return (x > y ? 1 : -1) * sign;
  });
}

// 全选：只作用于当前页，不能把其他页也选上
export function toggleAll(selected, pageIds, on) {
  const s = new Set(selected);
  for (const id of pageIds) { if (on) s.add(id); else s.delete(id); }
  return s;
}

// 半选：当前页部分选中
export function pageState(selected, pageIds) {
  const n = pageIds.filter((id) => selected.has(id)).length;
  if (n === 0) return 'none';
  if (n === pageIds.length) return 'all';
  return 'partial';
}

// 固定列：左侧固定的总宽度要参与剩余宽度计算
export function layout(totalWidth, columns) {
  const left = columns.filter((c) => c.fixed === 'left').reduce((a, c) => a + c.width, 0);
  const right = columns.filter((c) => c.fixed === 'right').reduce((a, c) => a + c.width, 0);
  const rest = totalWidth - left - right;
  return { left, right, rest: rest < 0 ? 0 : rest };
}

// 分组：按字段聚合，组内保持原有顺序
export function groupBy(rows, key) {
  const m = new Map();
  for (const r of rows) {
    const k = r[key];
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(r);
  }
  return [...m.entries()].map(([k, list]) => ({ key: k, rows: list }));
}

// ===== 横向对齐：表头与表体共用同一份列定义 =====
// 病因：表头、表体曾是两个独立滚动容器，宽度各自按内容算；固定列与自适应列
// 混排时两边总宽不同，逐列累计，列越多偏得越多。另外表体有竖向滚动条而表头
// 没有，gutter 差几个像素本身就是一个偏差源。
// 规则：列宽只允许解析一次，表头和表体都消费同一份结果，不允许各自再算。

// 列宽解析：有 width 的为固定列（px），其余按 flex 权重分配剩余宽度，
// minWidth 兜底；兜底撑爆可用宽度时允许总宽超过视口，交给横向滚动。
export function resolveColumnWidths(columns, viewportWidth, { gutter = 0 } = {}) {
  if (!Number.isFinite(viewportWidth) || viewportWidth < 0) throw new Error('viewportWidth 非法');
  const fixedSum = columns.reduce((a, c) => a + (Number.isFinite(c.width) ? c.width : 0), 0);
  const flexCols = columns.filter((c) => !Number.isFinite(c.width));
  const totalFlex = flexCols.reduce((a, c) => a + (c.flex ?? 1), 0);
  const available = Math.max(0, viewportWidth - gutter - fixedSum);
  const unit = totalFlex > 0 ? available / totalFlex : 0;
  const widths = columns.map((c) => {
    if (Number.isFinite(c.width)) {
      return { key: c.key, width: c.width, fixed: true, side: c.fixed ?? null };
    }
    return {
      key: c.key,
      width: Math.max(c.minWidth ?? 0, (c.flex ?? 1) * unit),
      fixed: false,
      side: null,
    };
  });
  return { widths, totalWidth: widths.reduce((a, w) => a + w.width, 0), viewportWidth, gutter };
}

// 不变量：表头各列宽之和等于表体各列宽之和。容差只留给子像素取整。
// 不满足就报警，不允许默默偏着。
export function checkColumnInvariant(headerWidths, bodyWidths, { tolerance = 1, onWarn = console.warn } = {}) {
  const n = Math.max(headerWidths.length, bodyWidths.length);
  let maxColumnDelta = 0;
  for (let i = 0; i < n; i++) {
    const d = Math.abs((headerWidths[i]?.width ?? 0) - (bodyWidths[i]?.width ?? 0));
    if (d > maxColumnDelta) maxColumnDelta = d;
  }
  const headerSum = headerWidths.reduce((a, w) => a + w.width, 0);
  const bodySum = bodyWidths.reduce((a, w) => a + w.width, 0);
  const delta = Math.abs(headerSum - bodySum);
  const ok = maxColumnDelta <= tolerance && delta <= tolerance;
  if (!ok) onWarn(`[table] 表头/表体列宽不一致：总宽差 ${delta}px，最大列差 ${maxColumnDelta}px`);
  return { ok, delta, maxColumnDelta, headerSum, bodySum };
}

// 固定列预算：固定列保留信息但吃掉可用宽度，默认不超过视口 30%
export function fixedBudget(columnLayout, viewportWidth, { maxRatio = 0.3 } = {}) {
  const fixedWidth = columnLayout.widths.filter((w) => w.side).reduce((a, w) => a + w.width, 0);
  const ratio = viewportWidth > 0 ? fixedWidth / viewportWidth : 0;
  return { fixedWidth, ratio, ok: ratio <= maxRatio };
}

// ===== 层级：固定列、表头、筛选浮层的堆叠次序 =====
// 固定列绝对定位，天然压过随横向滚动的表头；把表头整体抬高后，表头里的
// 下拉筛选又会被固定列挡住。解法是五级分层，浮层单独占最高层
// （实践中还应 portal 出滚动容器，避免被 overflow 裁掉）。
export const Z_LAYER = {
  BODY_CELL: 0,          // 普通表体单元格
  FIXED_BODY_CELL: 2,    // 固定列表体：压在滚动内容之上
  HEADER_CELL: 3,        // 普通表头：抬到固定列表体之上，横向滚动不被盖
  FIXED_HEADER_CELL: 4,  // 固定列表头：表头内部再抬一级
  HEADER_POPUP: 1000,    // 下拉筛选等浮层：最高，谁都不能挡它
};

export function layerFor({ header = false, fixed = false, popup = false } = {}) {
  if (popup) return Z_LAYER.HEADER_POPUP;
  if (header && fixed) return Z_LAYER.FIXED_HEADER_CELL;
  if (header) return Z_LAYER.HEADER_CELL;
  if (fixed) return Z_LAYER.FIXED_BODY_CELL;
  return Z_LAYER.BODY_CELL;
}

// 只校验序关系而不校验具体数值：层级整体缩放 ±20% 不影响正确性
export function checkStacking(layers = Z_LAYER) {
  const ordered = ['BODY_CELL', 'FIXED_BODY_CELL', 'HEADER_CELL', 'FIXED_HEADER_CELL', 'HEADER_POPUP'];
  for (let i = 1; i < ordered.length; i++) {
    if (!(layers[ordered[i]] > layers[ordered[i - 1]])) return { ok: false, violated: ordered[i] };
  }
  return { ok: true };
}

// ===== 纵向虚拟化：固定行高，只渲染可见窗口 =====
// 行高是设计常量，不做运行时测量：测量值在滚动过程中变化会让撑高和滚动条跳。
export const DEFAULT_ROW_HEIGHT = 40;

// 反例：表头不做横向虚拟化。横向滚动中列被回收/重建会闪，且表头与表体
// 回收节奏不一致时错位更严重。表头节点数等于列数，通常远小于行数，不需要虚拟化。
export const HEADER_HORIZONTAL_VIRTUALIZATION = false;

export function rowWindow({ scrollTop, viewportHeight, rowHeight = DEFAULT_ROW_HEIGHT, totalRows, overscan = 4 }) {
  if (rowHeight <= 0) throw new Error('行高必须为正的固定值，不支持测量行高');
  if (totalRows <= 0) return { start: 0, end: 0, paddingTop: 0, paddingBottom: 0, spacerHeight: 0 };
  const top = Math.max(0, scrollTop);
  const start = Math.max(0, Math.floor(top / rowHeight) - overscan);
  const end = Math.min(totalRows, Math.ceil((top + viewportHeight) / rowHeight) + overscan);
  return {
    start,
    end,
    paddingTop: start * rowHeight,
    paddingBottom: (totalRows - end) * rowHeight,
    spacerHeight: totalRows * rowHeight, // 按行高乘总行数撑开，否则滚动条会跳
  };
}

// 固定列的左偏移由列定义累计得出，不随 scrollLeft 移动
export function fixedLeftOffsets(columnLayout) {
  const out = [];
  let acc = 0;
  for (const w of columnLayout.widths) {
    if (w.side === 'left') {
      out.push({ key: w.key, left: acc });
      acc += w.width;
    }
  }
  return out;
}

// 滚动同步：纯函数，无内部状态。同一次滚动重放两次必须得到同样的对齐结果。
// 表头只同步横向位移，纵向滚动只属于表体。
export function syncedScroll({ scrollLeft = 0, scrollTop = 0 } = {}) {
  return {
    header: { scrollLeft, scrollTop: 0 },
    body: { scrollLeft, scrollTop },
  };
}

// ===== 实现路线选型：定制自由度与实现成本各打一次分（1-5，成本越低分越高）=====
export const IMPL_OPTIONS = [
  { id: 'dom', name: '分层 DOM 表格（共享列定义 + 虚拟化）', freedom: 4, cost: 4 },
  { id: 'canvas', name: '自绘表格（canvas/WebGL）', freedom: 5, cost: 2 },
  { id: 'native', name: '系统控件（原生表格）', freedom: 2, cost: 5 },
];

export function rankImplementations(options = IMPL_OPTIONS, { freedomWeight = 0.5, costWeight = 0.5 } = {}) {
  const sum = freedomWeight + costWeight;
  return options
    .map((o) => ({ ...o, score: (o.freedom * freedomWeight + o.cost * costWeight) / sum }))
    .sort((a, b) => b.score - a.score);
}

// 鲁棒性：权重在 ±20% 带内扰动，最优选择不变，结论才算可靠
export function robustWinner(options = IMPL_OPTIONS, { band = 0.2 } = {}) {
  const winner = rankImplementations(options)[0].id;
  for (const f of [0.5 * (1 - band), 0.5, 0.5 * (1 + band)]) {
    if (rankImplementations(options, { freedomWeight: f, costWeight: 1 - f })[0].id !== winner) {
      return { winner, stable: false, band };
    }
  }
  return { winner, stable: true, band };
}
