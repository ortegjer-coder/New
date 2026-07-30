/**
 * Pointer and keyboard interaction for the canvas.
 *
 * Gestures:
 *   drag node            move (moves the whole selection)
 *   drag port            draw a connection
 *   drag empty canvas    marquee select
 *   space / middle drag  pan
 *   wheel                zoom at cursor (shift+wheel pans horizontally)
 *   double click empty   new Task step
 */

import { connect, makeNode, removeEdges, removeNodes } from './graph.js';
import { curve, portPoint } from './render.js';

const GRID = 12;
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 2.5;

const snap = (value, on) => (on ? Math.round(value / GRID) * GRID : Math.round(value));

export class Interactions {
  constructor({ store, renderer, bus }) {
    this.store = store;
    this.renderer = renderer;
    this.bus = bus;
    this.gesture = null;
    this.spaceHeld = false;

    const svg = renderer.svg;
    svg.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    svg.addEventListener('pointermove', (e) => this.onPointerMove(e));
    svg.addEventListener('pointerup', (e) => this.onPointerUp(e));
    svg.addEventListener('pointercancel', () => this.cancel());
    svg.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    svg.addEventListener('dblclick', (e) => this.onDoubleClick(e));
    svg.addEventListener('contextmenu', (e) => e.preventDefault());

    window.addEventListener('keydown', (e) => this.onKeyDown(e));
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') this.spaceHeld = false;
    });
  }

  point(e) {
    return this.renderer.toGraph(e.clientX, e.clientY, this.store.state.view);
  }

  onPointerDown(e) {
    if (e.button === 2) return;
    const target = e.target;
    const svg = this.renderer.svg;
    svg.setPointerCapture(e.pointerId);

    const panning = e.button === 1 || this.spaceHeld;
    const port = target.closest?.('.port');
    const nodeEl = target.closest?.('.node');
    const edgeEl = target.closest?.('.edge');

    if (panning) {
      this.gesture = {
        kind: 'pan',
        startClient: { x: e.clientX, y: e.clientY },
        startView: { ...this.store.state.view },
      };
      svg.classList.add('is-panning');
      return;
    }

    if (port) {
      const nodeId = port.getAttribute('data-node');
      const dir = port.getAttribute('data-port');
      const node = this.store.state.graph.nodes.find((n) => n.id === nodeId);
      if (!node) return;
      this.gesture = { kind: 'connect', from: node, origin: portPoint(node, dir) };
      return;
    }

    if (nodeEl) {
      const id = nodeEl.getAttribute('data-node');
      const selection = this.store.state.selection;
      const additive = e.shiftKey || e.metaKey || e.ctrlKey;
      if (additive) {
        this.store.toggleSelect('nodes', id);
      } else if (!selection.nodes.includes(id)) {
        this.store.select({ nodes: [id] });
      }
      const ids = this.store.state.selection.nodes.includes(id)
        ? this.store.state.selection.nodes
        : [id];
      const nodes = this.store.state.graph.nodes.filter((n) => ids.includes(n.id));
      this.store.beginGesture();
      this.gesture = {
        kind: 'move',
        start: this.point(e),
        moved: false,
        items: nodes.map((n) => ({ node: n, x: n.x, y: n.y })),
      };
      return;
    }

    if (edgeEl) {
      const id = edgeEl.getAttribute('data-edge');
      if (e.shiftKey || e.metaKey || e.ctrlKey) this.store.toggleSelect('edges', id);
      else this.store.select({ edges: [id] });
      return;
    }

    // Empty canvas.
    if (!(e.shiftKey || e.metaKey || e.ctrlKey)) this.store.clearSelection();
    this.gesture = { kind: 'marquee', start: this.point(e), additive: e.shiftKey };
  }

  onPointerMove(e) {
    const g = this.gesture;
    if (!g) return;

    if (g.kind === 'pan') {
      this.store.setView({
        x: g.startView.x + (e.clientX - g.startClient.x),
        y: g.startView.y + (e.clientY - g.startClient.y),
      });
      return;
    }

    const p = this.point(e);

    if (g.kind === 'move') {
      const dx = p.x - g.start.x;
      const dy = p.y - g.start.y;
      if (Math.abs(dx) > 1 || Math.abs(dy) > 1) g.moved = true;
      const snapOn = this.store.state.snapToGrid && !e.altKey;
      this.store.mutate(() => {
        for (const item of g.items) {
          item.node.x = snap(item.x + dx, snapOn);
          item.node.y = snap(item.y + dy, snapOn);
        }
      }, { history: false, reason: 'drag' });
      return;
    }

    if (g.kind === 'connect') {
      const over = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.node');
      g.hoverId = over?.getAttribute('data-node') || null;
      this.renderer.setGhostEdge(curve(g.origin, p));
      this.renderer.svg.classList.toggle('is-connecting', true);
      return;
    }

    if (g.kind === 'marquee') {
      const rect = {
        x: Math.min(g.start.x, p.x),
        y: Math.min(g.start.y, p.y),
        w: Math.abs(p.x - g.start.x),
        h: Math.abs(p.y - g.start.y),
      };
      g.rect = rect;
      this.renderer.setMarquee(rect);
    }
  }

  onPointerUp(e) {
    const g = this.gesture;
    this.gesture = null;
    this.renderer.svg.releasePointerCapture?.(e.pointerId);
    this.renderer.svg.classList.remove('is-panning', 'is-connecting');
    if (!g) return;

    if (g.kind === 'move') {
      this.store.endGesture();
      if (g.moved) this.bus.emit('graph:changed');
      return;
    }

    if (g.kind === 'connect') {
      this.renderer.setGhostEdge(null);
      const targetId = g.hoverId;
      if (targetId && targetId !== g.from.id) {
        const edge = this.store.mutate(
          (graph) => connect(graph, g.from.id, targetId),
          { reason: 'connect' },
        );
        if (edge) {
          this.store.select({ edges: [edge.id] });
          this.bus.emit('graph:changed');
        }
      }
      return;
    }

    if (g.kind === 'marquee') {
      this.renderer.setMarquee(null);
      const rect = g.rect;
      if (!rect || rect.w < 3 || rect.h < 3) return;
      const hits = this.store.state.graph.nodes
        .filter((n) => n.x + n.w > rect.x && n.x < rect.x + rect.w
          && n.y + n.h > rect.y && n.y < rect.y + rect.h)
        .map((n) => n.id);
      this.store.select({ nodes: hits }, { additive: g.additive });
    }
  }

  cancel() {
    this.gesture = null;
    this.renderer.setGhostEdge(null);
    this.renderer.setMarquee(null);
  }

  onWheel(e) {
    e.preventDefault();
    const view = this.store.state.view;

    if (e.shiftKey) {
      this.store.setView({ x: view.x - e.deltaY });
      return;
    }

    const rect = this.renderer.svg.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    const factor = Math.exp(-e.deltaY * 0.0016);
    const k = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, view.k * factor));
    // Keep the graph point under the cursor pinned while zooming.
    this.store.setView({
      k,
      x: px - ((px - view.x) / view.k) * k,
      y: py - ((py - view.y) / view.k) * k,
    });
  }

  onDoubleClick(e) {
    const nodeEl = e.target.closest?.('.node');
    if (nodeEl) {
      this.bus.emit('node:rename', nodeEl.getAttribute('data-node'));
      return;
    }
    const p = this.point(e);
    const node = makeNode('task');
    node.x = snap(p.x - node.w / 2, this.store.state.snapToGrid);
    node.y = snap(p.y - node.h / 2, this.store.state.snapToGrid);
    this.store.mutate((graph) => graph.nodes.push(node), { reason: 'add-node' });
    this.store.select({ nodes: [node.id] });
    this.bus.emit('graph:changed');
    this.bus.emit('node:rename', node.id);
  }

  onKeyDown(e) {
    if (e.code === 'Space') this.spaceHeld = true;

    const tag = document.activeElement?.tagName;
    const typing = tag === 'INPUT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable;
    if (typing) return;

    const mod = e.metaKey || e.ctrlKey;
    const sel = this.store.state.selection;

    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) this.store.redo();
      else this.store.undo();
      this.bus.emit('graph:changed');
      return;
    }
    if (mod && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      this.store.redo();
      this.bus.emit('graph:changed');
      return;
    }
    if (mod && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      this.store.select({
        nodes: this.store.state.graph.nodes.map((n) => n.id),
        edges: this.store.state.graph.edges.map((x) => x.id),
      });
      return;
    }
    if (mod && e.key.toLowerCase() === 'd') {
      e.preventDefault();
      this.duplicateSelection();
      return;
    }

    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (!sel.nodes.length && !sel.edges.length) return;
      e.preventDefault();
      this.store.mutate((graph) => {
        removeNodes(graph, sel.nodes);
        removeEdges(graph, sel.edges);
      }, { reason: 'delete' });
      this.store.clearSelection();
      this.bus.emit('graph:changed');
      return;
    }

    if (e.key === 'Escape') {
      this.store.clearSelection();
      return;
    }

    if (e.key === 'Enter' && sel.nodes.length === 1) {
      e.preventDefault();
      this.bus.emit('node:rename', sel.nodes[0]);
      return;
    }

    if (e.key.startsWith('Arrow') && sel.nodes.length) {
      e.preventDefault();
      const step = e.shiftKey ? GRID * 4 : GRID;
      const dx = (e.key === 'ArrowRight' ? step : 0) - (e.key === 'ArrowLeft' ? step : 0);
      const dy = (e.key === 'ArrowDown' ? step : 0) - (e.key === 'ArrowUp' ? step : 0);
      this.store.mutate((graph) => {
        for (const node of graph.nodes) {
          if (sel.nodes.includes(node.id)) {
            node.x += dx;
            node.y += dy;
          }
        }
      }, { reason: 'nudge' });
      this.bus.emit('graph:changed');
    }
  }

  duplicateSelection() {
    const sel = this.store.state.selection;
    if (!sel.nodes.length) return;
    const created = [];
    this.store.mutate((graph) => {
      const map = new Map();
      for (const node of graph.nodes.filter((n) => sel.nodes.includes(n.id))) {
        const copy = makeNode(node.type, {
          text: node.text,
          notes: node.notes,
          x: node.x + GRID * 2,
          y: node.y + GRID * 2,
          w: node.w,
          h: node.h,
        });
        map.set(node.id, copy.id);
        graph.nodes.push(copy);
        created.push(copy.id);
      }
      // Keep edges that were fully inside the copied set.
      for (const edge of [...graph.edges]) {
        if (map.has(edge.from) && map.has(edge.to)) {
          connect(graph, map.get(edge.from), map.get(edge.to), edge.label);
        }
      }
    }, { reason: 'duplicate' });
    this.store.select({ nodes: created });
    this.bus.emit('graph:changed');
  }
}
