/**
 * Mermaid `flowchart` import / export.
 *
 * Mermaid is the lingua franca for diagrams in Markdown, so being able to
 * paste one in and get it back out makes this editor a step in a pipeline
 * rather than a silo.
 */

import { emptyGraph, makeEdge, makeNode, normalize, uid } from './graph.js';

const SHAPES = {
  stadium: ['([', '])'],
  subprocess: ['[[', ']]'],
  io: ['[/', '/]'],
  circle: ['((', '))'],
  rect: ['[', ']'],
  diamond: ['{', '}'],
  round: ['(', ')'],
};

// Longest opening delimiters first so "([" is never read as "(".
const SHAPE_ORDER = ['stadium', 'subprocess', 'io', 'circle', 'rect', 'diamond', 'round'];

const TYPE_TO_SHAPE = {
  start: 'stadium',
  end: 'circle',
  wait: 'stadium',
  task: 'rect',
  decision: 'diamond',
  io: 'io',
  subprocess: 'subprocess',
  ai: 'round',
};

const SHAPE_TO_TYPE = {
  stadium: 'start',
  circle: 'end',
  rect: 'task',
  diamond: 'decision',
  io: 'io',
  subprocess: 'subprocess',
  round: 'ai',
};

function escapeText(text) {
  return String(text).replace(/"/g, '#quot;').replace(/\r?\n/g, ' ');
}

function unescapeText(text) {
  return String(text).replace(/#quot;/g, '"').trim();
}

/** Mermaid ids must be bare words. */
function safeId(id, used) {
  let base = String(id).replace(/[^A-Za-z0-9_]/g, '_') || 'n';
  if (/^[0-9]/.test(base)) base = `n${base}`;
  let candidate = base;
  let i = 2;
  while (used.has(candidate)) candidate = `${base}_${i++}`;
  used.add(candidate);
  return candidate;
}

export function toMermaid(graph, { direction = 'TD' } = {}) {
  const used = new Set();
  const ids = new Map();
  for (const node of graph.nodes) ids.set(node.id, safeId(node.id, used));

  const lines = [`flowchart ${direction}`];

  for (const node of graph.nodes) {
    const shape = TYPE_TO_SHAPE[node.type] || 'rect';
    const [open, close] = SHAPES[shape];
    lines.push(`  ${ids.get(node.id)}${open}"${escapeText(node.text)}"${close}`);
  }

  for (const edge of graph.edges) {
    const from = ids.get(edge.from);
    const to = ids.get(edge.to);
    if (!from || !to) continue;
    const label = edge.label ? `|"${escapeText(edge.label)}"|` : '';
    lines.push(`  ${from} -->${label} ${to}`);
  }

  return lines.join('\n');
}

function parseNodeToken(token) {
  const trimmed = token.trim();
  if (!trimmed) return null;

  const idMatch = trimmed.match(/^([A-Za-z0-9_.-]+)/);
  if (!idMatch) return null;
  const id = idMatch[1];
  const rest = trimmed.slice(id.length).trim();

  if (!rest) return { id, shape: null, text: null };

  for (const shape of SHAPE_ORDER) {
    const [open, close] = SHAPES[shape];
    if (rest.startsWith(open) && rest.endsWith(close) && rest.length >= open.length + close.length) {
      let inner = rest.slice(open.length, rest.length - close.length).trim();
      if (
        (inner.startsWith('"') && inner.endsWith('"'))
        || (inner.startsWith("'") && inner.endsWith("'"))
      ) {
        inner = inner.slice(1, -1);
      }
      return { id, shape, text: unescapeText(inner) };
    }
  }

  return { id, shape: null, text: null };
}

/** Shape alone is ambiguous (a stadium is both Start and Wait), so read the text too. */
function inferType(shape, text) {
  const t = (text || '').trim().toLowerCase();
  if (/^(start|begin|trigger)\b/.test(t)) return 'start';
  if (/^(end|done|finish|stop|complete)\b/.test(t)) return 'end';
  if (shape === 'stadium' && /\b(wait|await|pause|approval|until)\b/.test(t)) return 'wait';
  if (shape) return SHAPE_TO_TYPE[shape] || 'task';
  if (t.endsWith('?')) return 'decision';
  return 'task';
}

// Two capture groups per arrow: `-- label -->` and `-->|label|`.
const ARROW = /\s*(?:--\s*([^->|]+?)\s*)?(?:-->|---|-\.->|-\.-|==>|===|~~~)\s*(?:\|\s*([^|]*?)\s*\|)?\s*/g;

export function fromMermaid(source, { name } = {}) {
  const graph = emptyGraph(name || 'Imported workflow');
  const nodesById = new Map();
  const seenPairs = new Set();

  const ensureNode = (token) => {
    const parsed = parseNodeToken(token);
    if (!parsed) return null;
    const existing = nodesById.get(parsed.id);
    if (existing) {
      // A later mention with a shape wins over a bare id reference.
      if (parsed.shape) {
        existing.type = inferType(parsed.shape, parsed.text ?? existing.text);
        if (parsed.text) existing.text = parsed.text;
      }
      return existing;
    }
    const type = inferType(parsed.shape, parsed.text ?? parsed.id);
    const node = makeNode(type, {
      id: parsed.id,
      text: parsed.text || parsed.id,
    });
    nodesById.set(parsed.id, node);
    graph.nodes.push(node);
    return node;
  };

  const statements = String(source)
    .split(/\r?\n|;/)
    .map((line) => line.replace(/%%.*$/, '').trim())
    .filter(Boolean);

  for (const line of statements) {
    if (/^(flowchart|graph)\b/i.test(line)) continue;
    if (/^(subgraph|end|classDef|class|style|linkStyle|click|direction)\b/i.test(line)) continue;

    ARROW.lastIndex = 0;
    if (!ARROW.test(line)) {
      ensureNode(line);
      continue;
    }

    ARROW.lastIndex = 0;
    const parts = line.split(ARROW);
    // parts = [token, dashLabel, pipeLabel, token, dashLabel, pipeLabel, token, ...]
    let previous = ensureNode(parts[0]);
    for (let i = 1; i < parts.length; i += 3) {
      const label = unescapeText(parts[i] || parts[i + 1] || '').replace(/^"|"$/g, '');
      const target = ensureNode(parts[i + 2] || '');
      if (previous && target && previous.id !== target.id) {
        const key = `${previous.id}->${target.id}`;
        if (!seenPairs.has(key)) {
          seenPairs.add(key);
          graph.edges.push(makeEdge(previous.id, target.id, { id: uid('e'), label }));
        }
      }
      previous = target || previous;
    }
  }

  return normalize(graph, { name: graph.name });
}
