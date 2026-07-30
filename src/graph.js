/**
 * Workflow graph model.
 *
 * A graph is plain JSON so it can be saved, diffed, sent to the assistant and
 * restored without any conversion step:
 *
 *   { id, name, nodes: [...], edges: [...] }
 *
 * Nodes carry their own geometry (x, y, w, h). Edges reference node ids.
 */

export const NODE_TYPES = {
  start: {
    label: 'Start',
    shape: 'stadium',
    accent: 'var(--n-start)',
    defaultText: 'Start',
    size: [140, 52],
    maxOut: 1,
    maxIn: 0,
  },
  task: {
    label: 'Task',
    shape: 'rect',
    accent: 'var(--n-task)',
    defaultText: 'Do the thing',
    size: [190, 62],
  },
  decision: {
    label: 'Decision',
    shape: 'diamond',
    accent: 'var(--n-decision)',
    defaultText: 'Condition met?',
    size: [190, 96],
    minOut: 2,
  },
  io: {
    label: 'Input / Output',
    shape: 'parallelogram',
    accent: 'var(--n-io)',
    defaultText: 'Collect input',
    size: [190, 62],
  },
  ai: {
    label: 'AI step',
    shape: 'rect-ai',
    accent: 'var(--n-ai)',
    defaultText: 'Model call',
    size: [190, 62],
  },
  subprocess: {
    label: 'Subprocess',
    shape: 'subprocess',
    accent: 'var(--n-subprocess)',
    defaultText: 'Run sub-workflow',
    size: [200, 62],
  },
  wait: {
    label: 'Wait / Event',
    shape: 'stadium',
    accent: 'var(--n-wait)',
    defaultText: 'Wait for approval',
    size: [180, 56],
  },
  end: {
    label: 'End',
    shape: 'stadium',
    accent: 'var(--n-end)',
    defaultText: 'Done',
    size: [140, 52],
    maxOut: 0,
  },
};

export const NODE_TYPE_KEYS = Object.keys(NODE_TYPES);

let counter = 0;

/** Ids are readable on purpose — they show up in exports and assistant prompts. */
export function uid(prefix = 'n') {
  counter += 1;
  return `${prefix}${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function emptyGraph(name = 'Untitled workflow') {
  return { id: uid('g'), name, nodes: [], edges: [] };
}

export function makeNode(type, patch = {}) {
  const spec = NODE_TYPES[type] || NODE_TYPES.task;
  const [w, h] = spec.size;
  return {
    id: uid(),
    type: NODE_TYPES[type] ? type : 'task',
    text: spec.defaultText,
    notes: '',
    x: 0,
    y: 0,
    w,
    h,
    ...patch,
  };
}

export function makeEdge(from, to, patch = {}) {
  return { id: uid('e'), from, to, label: '', ...patch };
}

export function clone(graph) {
  return JSON.parse(JSON.stringify(graph));
}

export function getNode(graph, id) {
  return graph.nodes.find((n) => n.id === id) || null;
}

export function addNode(graph, node) {
  graph.nodes.push(node);
  return node;
}

export function removeNodes(graph, ids) {
  const set = new Set(ids);
  graph.nodes = graph.nodes.filter((n) => !set.has(n.id));
  graph.edges = graph.edges.filter((e) => !set.has(e.from) && !set.has(e.to));
}

export function removeEdges(graph, ids) {
  const set = new Set(ids);
  graph.edges = graph.edges.filter((e) => !set.has(e.id));
}

export function connect(graph, from, to, label = '') {
  if (from === to) return null;
  const exists = graph.edges.some((e) => e.from === from && e.to === to);
  if (exists) return null;
  if (!getNode(graph, from) || !getNode(graph, to)) return null;
  const edge = makeEdge(from, to, { label });
  graph.edges.push(edge);
  return edge;
}

export function outgoing(graph, id) {
  return graph.edges.filter((e) => e.from === id);
}

export function incoming(graph, id) {
  return graph.edges.filter((e) => e.to === id);
}

export function bounds(nodes) {
  if (!nodes.length) return { x: 0, y: 0, w: 0, h: 0 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + n.w);
    maxY = Math.max(maxY, n.y + n.h);
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/**
 * Accept a loosely-shaped graph (hand-written JSON, assistant output, an old
 * save file) and return something the editor can render without crashing.
 * Unknown node types become tasks; edges pointing at missing nodes are dropped.
 */
export function normalize(input, { name } = {}) {
  const src = input && typeof input === 'object' ? input : {};
  const graph = emptyGraph(name || src.name || 'Untitled workflow');
  if (src.id) graph.id = String(src.id);

  const seen = new Map();
  for (const raw of Array.isArray(src.nodes) ? src.nodes : []) {
    if (!raw || typeof raw !== 'object') continue;
    const id = raw.id ? String(raw.id) : uid();
    if (seen.has(id)) continue;
    const type = NODE_TYPES[raw.type] ? raw.type : 'task';
    const [dw, dh] = NODE_TYPES[type].size;
    const node = makeNode(type, {
      id,
      text: String(raw.text ?? raw.label ?? NODE_TYPES[type].defaultText),
      notes: String(raw.notes ?? ''),
      x: Number.isFinite(raw.x) ? raw.x : 0,
      y: Number.isFinite(raw.y) ? raw.y : 0,
      w: Number.isFinite(raw.w) && raw.w > 40 ? raw.w : dw,
      h: Number.isFinite(raw.h) && raw.h > 30 ? raw.h : dh,
    });
    seen.set(id, node);
    graph.nodes.push(node);
  }

  const pairs = new Set();
  for (const raw of Array.isArray(src.edges) ? src.edges : []) {
    if (!raw || typeof raw !== 'object') continue;
    const from = String(raw.from ?? raw.source ?? '');
    const to = String(raw.to ?? raw.target ?? '');
    if (!seen.has(from) || !seen.has(to) || from === to) continue;
    const key = `${from}->${to}`;
    if (pairs.has(key)) continue;
    pairs.add(key);
    graph.edges.push(makeEdge(from, to, {
      id: raw.id ? String(raw.id) : uid('e'),
      label: String(raw.label ?? ''),
    }));
  }

  return graph;
}

/** Strip geometry — this is what the assistant sees and returns. */
export function toSpec(graph) {
  return {
    name: graph.name,
    nodes: graph.nodes.map((n) => ({
      id: n.id,
      type: n.type,
      text: n.text,
      ...(n.notes ? { notes: n.notes } : {}),
    })),
    edges: graph.edges.map((e) => ({
      from: e.from,
      to: e.to,
      ...(e.label ? { label: e.label } : {}),
    })),
  };
}
