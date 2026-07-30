/**
 * SVG renderer.
 *
 * Elements are reconciled by id rather than rebuilt, so dragging a node does
 * not churn the whole DOM and the browser keeps focus/hover state.
 */

import { NODE_TYPES } from './graph.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
export const PORT_DIRS = ['top', 'right', 'bottom', 'left'];

function svg(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined) continue;
    node.setAttribute(key, String(value));
  }
  return node;
}

export function center(node) {
  return { x: node.x + node.w / 2, y: node.y + node.h / 2 };
}

export function portPoint(node, dir) {
  const c = center(node);
  switch (dir) {
    case 'top': return { x: c.x, y: node.y };
    case 'bottom': return { x: c.x, y: node.y + node.h };
    case 'left': return { x: node.x, y: c.y };
    default: return { x: node.x + node.w, y: c.y };
  }
}

/** Where a line aimed at `target` leaves `node`'s outline. */
export function anchor(node, target) {
  const c = center(node);
  const dx = target.x - c.x;
  const dy = target.y - c.y;
  if (dx === 0 && dy === 0) return c;

  const hw = node.w / 2;
  const hh = node.h / 2;
  const shape = (NODE_TYPES[node.type] || NODE_TYPES.task).shape;

  if (shape === 'diamond') {
    // |x|/hw + |y|/hh = 1
    const t = 1 / (Math.abs(dx) / hw + Math.abs(dy) / hh);
    return { x: c.x + dx * t, y: c.y + dy * t };
  }

  const t = Math.min(hw / Math.abs(dx || 1e-6), hh / Math.abs(dy || 1e-6));
  return { x: c.x + dx * t, y: c.y + dy * t };
}

export function edgeGeometry(from, to) {
  const a = anchor(from, center(to));
  const b = anchor(to, center(from));
  return curve(a, b);
}

export function curve(a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const vertical = Math.abs(dy) >= Math.abs(dx);
  const pull = Math.max(28, Math.min(90, (vertical ? Math.abs(dy) : Math.abs(dx)) * 0.45));
  const sx = Math.sign(dx) || 1;
  const sy = Math.sign(dy) || 1;
  const c1 = vertical ? { x: a.x, y: a.y + sy * pull } : { x: a.x + sx * pull, y: a.y };
  const c2 = vertical ? { x: b.x, y: b.y - sy * pull } : { x: b.x - sx * pull, y: b.y };
  return {
    a,
    b,
    d: `M ${a.x} ${a.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${b.x} ${b.y}`,
    mid: {
      x: (a.x + 3 * c1.x + 3 * c2.x + b.x) / 8,
      y: (a.y + 3 * c1.y + 3 * c2.y + b.y) / 8,
    },
  };
}

function shapePath(node) {
  const { x, y, w, h } = node;
  const shape = (NODE_TYPES[node.type] || NODE_TYPES.task).shape;
  switch (shape) {
    case 'diamond':
      return `M ${x + w / 2} ${y} L ${x + w} ${y + h / 2} L ${x + w / 2} ${y + h} L ${x} ${y + h / 2} Z`;
    case 'parallelogram': {
      const k = Math.min(24, w * 0.18);
      return `M ${x + k} ${y} L ${x + w} ${y} L ${x + w - k} ${y + h} L ${x} ${y + h} Z`;
    }
    case 'stadium': {
      const r = h / 2;
      return `M ${x + r} ${y} L ${x + w - r} ${y} A ${r} ${r} 0 0 1 ${x + w - r} ${y + h} L ${x + r} ${y + h} A ${r} ${r} 0 0 1 ${x + r} ${y} Z`;
    }
    default: {
      const r = 10;
      return `M ${x + r} ${y} L ${x + w - r} ${y} Q ${x + w} ${y} ${x + w} ${y + r} L ${x + w} ${y + h - r} Q ${x + w} ${y + h} ${x + w - r} ${y + h} L ${x + r} ${y + h} Q ${x} ${y + h} ${x} ${y + h - r} L ${x} ${y + r} Q ${x} ${y} ${x + r} ${y} Z`;
    }
  }
}

/** Cheap word wrap — good enough for short step labels, no text measurement. */
function wrapLines(text, width, fontSize = 13, maxLines = 3) {
  const usable = Math.max(4, Math.floor((width - 24) / (fontSize * 0.56)));
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (candidate.length <= usable) {
      line = candidate;
    } else {
      if (line) lines.push(line);
      line = word.length > usable ? `${word.slice(0, usable - 1)}…` : word;
    }
    if (lines.length === maxLines) break;
  }
  if (line && lines.length < maxLines) lines.push(line);
  if (!lines.length) lines.push('');
  const consumed = lines.join(' ').replace(/…$/, '').length;
  if (consumed < String(text || '').replace(/\s+/g, ' ').trim().length) {
    lines[lines.length - 1] = `${lines[lines.length - 1].slice(0, Math.max(1, usable - 1))}…`;
  }
  return lines;
}

export class Renderer {
  constructor(root) {
    this.root = root;
    this.svg = svg('svg', { class: 'canvas', xmlns: SVG_NS });
    this.svg.innerHTML = `
      <defs>
        <pattern id="grid-pattern" width="24" height="24" patternUnits="userSpaceOnUse">
          <path d="M 24 0 L 0 0 0 24" fill="none" stroke="var(--grid)" stroke-width="1"/>
        </pattern>
        <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5"
                markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--edge)"/>
        </marker>
        <marker id="arrow-active" viewBox="0 0 10 10" refX="9" refY="5"
                markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--accent)"/>
        </marker>
      </defs>`;

    this.grid = svg('rect', { class: 'grid', x: '-50%', y: '-50%', width: '200%', height: '200%', fill: 'url(#grid-pattern)' });
    this.viewport = svg('g', { class: 'viewport' });
    this.edgeLayer = svg('g', { class: 'layer-edges' });
    this.nodeLayer = svg('g', { class: 'layer-nodes' });
    this.overlay = svg('g', { class: 'layer-overlay' });

    this.viewport.append(this.edgeLayer, this.nodeLayer, this.overlay);
    this.svg.append(this.grid, this.viewport);
    root.append(this.svg);

    this.nodeEls = new Map();
    this.edgeEls = new Map();
  }

  applyView(view) {
    this.viewport.setAttribute('transform', `translate(${view.x} ${view.y}) scale(${view.k})`);
    this.grid.setAttribute(
      'transform',
      `translate(${view.x % (24 * view.k)} ${view.y % (24 * view.k)}) scale(${view.k})`,
    );
  }

  /** Screen (client) coordinates -> graph coordinates. */
  toGraph(clientX, clientY, view) {
    const rect = this.svg.getBoundingClientRect();
    return {
      x: (clientX - rect.left - view.x) / view.k,
      y: (clientY - rect.top - view.y) / view.k,
    };
  }

  render(state, { issuesByNode = new Map() } = {}) {
    const { graph, selection } = state;
    const selectedNodes = new Set(selection.nodes);
    const selectedEdges = new Set(selection.edges);
    const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));

    // --- edges ---
    const liveEdges = new Set();
    for (const edge of graph.edges) {
      const from = nodeById.get(edge.from);
      const to = nodeById.get(edge.to);
      if (!from || !to) continue;
      liveEdges.add(edge.id);

      let entry = this.edgeEls.get(edge.id);
      if (!entry) {
        const group = svg('g', { class: 'edge', 'data-edge': edge.id });
        const hit = svg('path', { class: 'edge-hit' });
        const line = svg('path', { class: 'edge-line', 'marker-end': 'url(#arrow)' });
        const labelBg = svg('rect', { class: 'edge-label-bg', rx: 5 });
        const label = svg('text', { class: 'edge-label', 'text-anchor': 'middle', dy: '0.32em' });
        group.append(hit, line, labelBg, label);
        this.edgeLayer.append(group);
        entry = { group, hit, line, labelBg, label };
        this.edgeEls.set(edge.id, entry);
      }

      const geo = edgeGeometry(from, to);
      entry.line.setAttribute('d', geo.d);
      entry.hit.setAttribute('d', geo.d);
      const active = selectedEdges.has(edge.id);
      entry.group.classList.toggle('is-selected', active);
      entry.line.setAttribute('marker-end', active ? 'url(#arrow-active)' : 'url(#arrow)');

      const text = String(edge.label || '').trim();
      entry.label.textContent = text;
      if (text) {
        entry.label.setAttribute('x', geo.mid.x);
        entry.label.setAttribute('y', geo.mid.y);
        const width = text.length * 6.4 + 12;
        entry.labelBg.setAttribute('x', geo.mid.x - width / 2);
        entry.labelBg.setAttribute('y', geo.mid.y - 9);
        entry.labelBg.setAttribute('width', width);
        entry.labelBg.setAttribute('height', 18);
        entry.labelBg.style.display = '';
      } else {
        entry.labelBg.style.display = 'none';
      }
    }
    for (const [id, entry] of this.edgeEls) {
      if (!liveEdges.has(id)) {
        entry.group.remove();
        this.edgeEls.delete(id);
      }
    }

    // --- nodes ---
    const liveNodes = new Set();
    for (const node of graph.nodes) {
      liveNodes.add(node.id);
      let entry = this.nodeEls.get(node.id);
      if (!entry) {
        const group = svg('g', { class: 'node', 'data-node': node.id });
        const shape = svg('path', { class: 'node-shape' });
        const badge = svg('circle', { class: 'node-badge', r: 5 });
        const text = svg('text', { class: 'node-text', 'text-anchor': 'middle' });
        const ports = svg('g', { class: 'ports' });
        for (const dir of PORT_DIRS) {
          ports.append(svg('circle', { class: 'port', r: 5.5, 'data-port': dir, 'data-node': node.id }));
        }
        group.append(shape, badge, text, ports);
        this.nodeLayer.append(group);
        entry = { group, shape, badge, text, ports };
        this.nodeEls.set(node.id, entry);
      }

      const spec = NODE_TYPES[node.type] || NODE_TYPES.task;
      entry.group.setAttribute('class', `node type-${node.type}`);
      entry.group.classList.toggle('is-selected', selectedNodes.has(node.id));
      entry.group.style.setProperty('--node-accent', spec.accent);
      entry.shape.setAttribute('d', shapePath(node));

      const worst = issuesByNode.get(node.id);
      entry.badge.style.display = worst ? '' : 'none';
      if (worst) {
        entry.badge.setAttribute('cx', node.x + node.w - 8);
        entry.badge.setAttribute('cy', node.y + 8);
        entry.badge.setAttribute('class', `node-badge level-${worst}`);
      }

      // Diamonds and parallelograms are narrower than their bounding box where
      // the text sits, so wrap earlier for them.
      const wrapWidth = spec.shape === 'diamond' ? node.w * 0.68
        : spec.shape === 'parallelogram' ? node.w * 0.84
          : node.w;
      const lines = wrapLines(node.text, wrapWidth);
      const c = center(node);
      entry.text.setAttribute('x', c.x);
      entry.text.setAttribute('y', c.y - ((lines.length - 1) * 16) / 2);
      entry.text.textContent = '';
      lines.forEach((line, i) => {
        const tspan = svg('tspan', { x: c.x, dy: i === 0 ? '0.34em' : '1.22em' });
        tspan.textContent = line;
        entry.text.append(tspan);
      });

      [...entry.ports.children].forEach((port) => {
        const p = portPoint(node, port.getAttribute('data-port'));
        port.setAttribute('cx', p.x);
        port.setAttribute('cy', p.y);
      });
    }
    for (const [id, entry] of this.nodeEls) {
      if (!liveNodes.has(id)) {
        entry.group.remove();
        this.nodeEls.delete(id);
      }
    }

    this.applyView(state.view);
  }

  setGhostEdge(geo) {
    if (!this.ghost) {
      this.ghost = svg('path', { class: 'edge-ghost', 'marker-end': 'url(#arrow-active)' });
      this.overlay.append(this.ghost);
    }
    if (!geo) {
      this.ghost.style.display = 'none';
      return;
    }
    this.ghost.style.display = '';
    this.ghost.setAttribute('d', geo.d);
  }

  setMarquee(rect) {
    if (!this.marquee) {
      this.marquee = svg('rect', { class: 'marquee', rx: 3 });
      this.overlay.append(this.marquee);
    }
    if (!rect) {
      this.marquee.style.display = 'none';
      return;
    }
    this.marquee.style.display = '';
    this.marquee.setAttribute('x', rect.x);
    this.marquee.setAttribute('y', rect.y);
    this.marquee.setAttribute('width', rect.w);
    this.marquee.setAttribute('height', rect.h);
  }
}
