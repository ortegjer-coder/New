/**
 * Editor state: the graph, the selection, the viewport, and undo history.
 *
 * History is snapshot based. Workflow graphs are small (tens of nodes), so
 * cloning the whole thing per edit costs nothing measurable and removes a
 * whole category of "the inverse operation was wrong" bugs.
 */

import { clone, emptyGraph, normalize } from './graph.js';

const STORAGE_KEY = 'flowforge:doc:v1';
const HISTORY_LIMIT = 120;

export class Store {
  constructor(graph = emptyGraph()) {
    this.state = {
      graph,
      selection: { nodes: [], edges: [] },
      view: { x: 0, y: 0, k: 1 },
      direction: 'TB',
      snapToGrid: true,
      dirty: false,
    };
    this.undoStack = [];
    this.redoStack = [];
    this.listeners = new Set();
    this.pending = null;
    this.saveTimer = null;
  }

  subscribe(fn) {
    this.listeners.add(fn);
    fn(this.state, { reason: 'subscribe' });
    return () => this.listeners.delete(fn);
  }

  emit(reason = 'change') {
    for (const fn of this.listeners) fn(this.state, { reason });
  }

  /**
   * Apply a mutation.
   *  - history: push the previous graph onto the undo stack first
   *  - silent:  mutate without notifying (used mid-drag, paired with a final emit)
   */
  mutate(fn, { history = true, reason = 'change', silent = false } = {}) {
    if (history) this.pushHistory();
    const result = fn(this.state.graph, this.state);
    this.state.dirty = true;
    this.scheduleSave();
    if (!silent) this.emit(reason);
    return result;
  }

  pushHistory() {
    this.undoStack.push(clone(this.state.graph));
    if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift();
    this.redoStack.length = 0;
  }

  /** Snapshot once before a gesture (drag, resize) that emits many mutations. */
  beginGesture() {
    this.pending = clone(this.state.graph);
  }

  endGesture() {
    if (!this.pending) return;
    const before = JSON.stringify(this.pending);
    if (before !== JSON.stringify(this.state.graph)) {
      this.undoStack.push(this.pending);
      if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift();
      this.redoStack.length = 0;
    }
    this.pending = null;
  }

  undo() {
    if (!this.undoStack.length) return false;
    this.redoStack.push(clone(this.state.graph));
    this.state.graph = this.undoStack.pop();
    this.pruneSelection();
    this.scheduleSave();
    this.emit('undo');
    return true;
  }

  redo() {
    if (!this.redoStack.length) return false;
    this.undoStack.push(clone(this.state.graph));
    this.state.graph = this.redoStack.pop();
    this.pruneSelection();
    this.scheduleSave();
    this.emit('redo');
    return true;
  }

  canUndo() {
    return this.undoStack.length > 0;
  }

  canRedo() {
    return this.redoStack.length > 0;
  }

  replaceGraph(graph, { history = true, reason = 'replace' } = {}) {
    if (history) this.pushHistory();
    this.state.graph = normalize(graph, { name: graph.name });
    this.pruneSelection();
    this.state.dirty = true;
    this.scheduleSave();
    this.emit(reason);
  }

  select({ nodes = [], edges = [] }, { additive = false } = {}) {
    const sel = this.state.selection;
    this.state.selection = additive
      ? {
        nodes: [...new Set([...sel.nodes, ...nodes])],
        edges: [...new Set([...sel.edges, ...edges])],
      }
      : { nodes: [...new Set(nodes)], edges: [...new Set(edges)] };
    this.emit('selection');
  }

  toggleSelect(kind, id) {
    const sel = this.state.selection;
    const list = sel[kind];
    this.state.selection = {
      ...sel,
      [kind]: list.includes(id) ? list.filter((x) => x !== id) : [...list, id],
    };
    this.emit('selection');
  }

  clearSelection() {
    this.select({ nodes: [], edges: [] });
  }

  pruneSelection() {
    const nodeIds = new Set(this.state.graph.nodes.map((n) => n.id));
    const edgeIds = new Set(this.state.graph.edges.map((e) => e.id));
    this.state.selection = {
      nodes: this.state.selection.nodes.filter((id) => nodeIds.has(id)),
      edges: this.state.selection.edges.filter((id) => edgeIds.has(id)),
    };
  }

  setView(view, { silent = false } = {}) {
    this.state.view = { ...this.state.view, ...view };
    if (!silent) this.emit('view');
  }

  setDirection(direction) {
    this.state.direction = direction;
    this.emit('settings');
  }

  // --- persistence ------------------------------------------------------

  scheduleSave() {
    if (typeof localStorage === 'undefined') return;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.save(), 400);
  }

  save() {
    if (typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        graph: this.state.graph,
        view: this.state.view,
        direction: this.state.direction,
        savedAt: new Date().toISOString(),
      }));
      this.state.dirty = false;
      this.emit('saved');
    } catch {
      /* quota or private mode — the editor still works, just without autosave */
    }
  }

  static load() {
    if (typeof localStorage === 'undefined') return null;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed?.graph?.nodes?.length) return null;
      return parsed;
    } catch {
      return null;
    }
  }
}
