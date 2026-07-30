/**
 * Application wiring: toolbar, palette, inspector, checks panel, assistant,
 * import/export. Everything below talks to the Store and re-renders from it.
 */

import {
  NODE_TYPES,
  NODE_TYPE_KEYS,
  bounds,
  clone,
  connect,
  emptyGraph,
  makeNode,
  normalize,
  removeEdges,
  removeNodes,
} from './graph.js';
import { Store } from './store.js';
import { Renderer } from './render.js';
import { Interactions } from './interact.js';
import { layout } from './layout.js';
import { lint } from './lint.js';
import { fromMermaid, toMermaid } from './mermaid.js';
import { MODES, assist, assistantStatus } from './ai.js';
import { sampleWorkflow } from './sample.js';

const $ = (sel) => document.querySelector(sel);

/** Minimal pub/sub so interactions can nudge the UI without importing it. */
const bus = {
  map: new Map(),
  on(name, fn) { (this.map.get(name) || this.map.set(name, []).get(name)).push(fn); },
  emit(name, payload) { (this.map.get(name) || []).forEach((fn) => fn(payload)); },
};

const saved = Store.load();
const store = new Store(saved ? normalize(saved.graph) : sampleWorkflow());
if (saved?.view) store.state.view = saved.view;
if (saved?.direction) store.state.direction = saved.direction;

const renderer = new Renderer($('#canvas-host'));
// eslint-disable-next-line no-new
new Interactions({ store, renderer, bus });

let currentIssues = [];
let activeMode = 'generate';
let inflight = null;

// --------------------------------------------------------------------------
// render loop
// --------------------------------------------------------------------------

function severityRank(level) {
  return level === 'error' ? 2 : level === 'warn' ? 1 : 0;
}

function worstByNode(issues) {
  const map = new Map();
  for (const issue of issues) {
    for (const id of issue.nodes) {
      const current = map.get(id);
      if (!current || severityRank(issue.level) > severityRank(current)) map.set(id, issue.level);
    }
  }
  return map;
}

// Reasons that must not tear down the inspector: they either fire per pointer
// frame or originate from an input the user is currently typing into.
const KEEP_INSPECTOR = new Set(['edit-text', 'edit-notes', 'edit-edge', 'rename-doc', 'drag', 'view']);
const SKIP_LINT = new Set(['view', 'selection', 'saved', 'drag']);

store.subscribe((state, meta) => {
  if (!SKIP_LINT.has(meta.reason)) {
    currentIssues = lint(state.graph);
    renderChecks();
  }
  renderer.render(state, { issuesByNode: worstByNode(currentIssues) });
  if (!KEEP_INSPECTOR.has(meta.reason)) renderInspector();
  syncDocName();
  renderStatus(meta.reason);
});

/** Keep the title field in step with the graph, but never while it has focus. */
function syncDocName() {
  const input = $('#doc-name');
  if (input && document.activeElement !== input && input.value !== store.state.graph.name) {
    input.value = store.state.graph.name;
  }
}

bus.on('graph:changed', () => {
  currentIssues = lint(store.state.graph);
  renderChecks();
});

bus.on('node:rename', (id) => {
  store.select({ nodes: [id] });
  showTab('inspector');
  requestAnimationFrame(() => {
    const input = $('#insp-text');
    if (input) {
      input.focus();
      input.select();
    }
  });
});

// --------------------------------------------------------------------------
// palette
// --------------------------------------------------------------------------

function buildPalette() {
  const host = $('#palette-list');
  host.innerHTML = '';
  for (const key of NODE_TYPE_KEYS) {
    const spec = NODE_TYPES[key];
    const button = document.createElement('button');
    button.className = 'palette-item';
    button.type = 'button';
    button.innerHTML = `<span class="swatch ${spec.shape}" style="--sw:${spec.accent}"></span><span>${spec.label}</span>`;
    button.addEventListener('click', () => addNodeAtViewCenter(key));
    host.append(button);
  }
}

function viewCenter() {
  const rect = renderer.svg.getBoundingClientRect();
  return renderer.toGraph(rect.left + rect.width / 2, rect.top + rect.height / 2, store.state.view);
}

function addNodeAtViewCenter(type) {
  const node = makeNode(type);
  const c = viewCenter();
  node.x = Math.round((c.x - node.w / 2) / 12) * 12;
  node.y = Math.round((c.y - node.h / 2) / 12) * 12;

  // If exactly one node is selected, chain the new step after it.
  const selected = store.state.selection.nodes;
  store.mutate((graph) => {
    graph.nodes.push(node);
    if (selected.length === 1) {
      const prev = graph.nodes.find((n) => n.id === selected[0]);
      if (prev && prev.type !== 'end') {
        node.x = prev.x;
        node.y = prev.y + prev.h + 84;
        connect(graph, prev.id, node.id);
      }
    }
  }, { reason: 'add-node' });

  store.select({ nodes: [node.id] });
  bus.emit('graph:changed');
  bus.emit('node:rename', node.id);
}

// --------------------------------------------------------------------------
// inspector
// --------------------------------------------------------------------------

function renderInspector() {
  const host = $('#inspector');
  if (!host) return;
  const { graph, selection } = store.state;

  if (selection.nodes.length === 1 && !selection.edges.length) {
    renderNodeInspector(host, graph.nodes.find((n) => n.id === selection.nodes[0]));
    return;
  }
  if (selection.edges.length === 1 && !selection.nodes.length) {
    renderEdgeInspector(host, graph.edges.find((e) => e.id === selection.edges[0]));
    return;
  }
  if (selection.nodes.length > 1) {
    renderMultiInspector(host, selection.nodes.length);
    return;
  }

  host.innerHTML = `
    <div class="field">
      <label for="insp-doc">Workflow</label>
      <input id="insp-doc" value="${escapeHtml(graph.name)}" />
    </div>
    <p class="empty">Select a step or connection to edit it.<br />Nothing selected shows workflow settings.</p>
    <div class="meta">${graph.nodes.length} steps · ${graph.edges.length} connections</div>`;
  bindLive($('#insp-doc'), (value) => {
    store.mutate((g) => { g.name = value; }, { history: false, reason: 'rename-doc', silent: true });
    $('#doc-name').value = value;
  });
}

function renderNodeInspector(host, node) {
  if (!node) return;
  host.innerHTML = `
    <div class="field">
      <label for="insp-type">Step type</label>
      <select id="insp-type">
        ${NODE_TYPE_KEYS.map((key) => `<option value="${key}"${key === node.type ? ' selected' : ''}>${NODE_TYPES[key].label}</option>`).join('')}
      </select>
    </div>
    <div class="field">
      <label for="insp-text">Label</label>
      <input id="insp-text" value="${escapeHtml(node.text)}" />
    </div>
    <div class="field">
      <label for="insp-notes">Notes</label>
      <textarea id="insp-notes" rows="5" placeholder="Owner, SLA, systems involved…">${escapeHtml(node.notes)}</textarea>
    </div>
    <div class="field">
      <label>Connections</label>
      <div class="meta" style="margin:0;padding:0;border:0">
        ${describeConnections(node)}
      </div>
    </div>
    <button class="ghost" id="insp-delete">Delete step</button>
    <div class="meta">id ${node.id}</div>`;

  $('#insp-type').addEventListener('change', (e) => {
    const type = e.target.value;
    store.mutate((g) => {
      const target = g.nodes.find((n) => n.id === node.id);
      if (!target) return;
      target.type = type;
      const [w, h] = NODE_TYPES[type].size;
      target.w = w;
      target.h = h;
    }, { reason: 'retype' });
    bus.emit('graph:changed');
  });

  bindLive($('#insp-text'), (value) => {
    store.mutate((g) => {
      const target = g.nodes.find((n) => n.id === node.id);
      if (target) target.text = value;
    }, { history: false, reason: 'edit-text' });
  });

  bindLive($('#insp-notes'), (value) => {
    store.mutate((g) => {
      const target = g.nodes.find((n) => n.id === node.id);
      if (target) target.notes = value;
    }, { history: false, reason: 'edit-notes' });
  });

  $('#insp-delete').addEventListener('click', () => {
    store.mutate((g) => removeNodes(g, [node.id]), { reason: 'delete' });
    store.clearSelection();
    bus.emit('graph:changed');
  });
}

function describeConnections(node) {
  const { graph } = store.state;
  const label = (id) => escapeHtml(graph.nodes.find((n) => n.id === id)?.text || id);
  const inc = graph.edges.filter((e) => e.to === node.id).map((e) => `← ${label(e.from)}`);
  const out = graph.edges.filter((e) => e.from === node.id)
    .map((e) => `→ ${label(e.to)}${e.label ? ` <em>(${escapeHtml(e.label)})</em>` : ''}`);
  const all = [...inc, ...out];
  return all.length ? all.join('<br />') : 'none yet';
}

function renderEdgeInspector(host, edge) {
  if (!edge) return;
  const { graph } = store.state;
  const name = (id) => escapeHtml(graph.nodes.find((n) => n.id === id)?.text || id);
  host.innerHTML = `
    <div class="field">
      <label for="insp-edge-label">Branch label</label>
      <input id="insp-edge-label" value="${escapeHtml(edge.label)}" placeholder="yes / no / on failure" />
    </div>
    <div class="field">
      <label>Connection</label>
      <div class="meta" style="margin:0;padding:0;border:0">${name(edge.from)} → ${name(edge.to)}</div>
    </div>
    <button class="ghost" id="insp-flip">Reverse direction</button>
    <button class="ghost" id="insp-edge-delete">Delete connection</button>`;

  bindLive($('#insp-edge-label'), (value) => {
    store.mutate((g) => {
      const target = g.edges.find((e) => e.id === edge.id);
      if (target) target.label = value;
    }, { history: false, reason: 'edit-edge' });
  });

  $('#insp-flip').addEventListener('click', () => {
    store.mutate((g) => {
      const target = g.edges.find((e) => e.id === edge.id);
      if (!target) return;
      [target.from, target.to] = [target.to, target.from];
    }, { reason: 'flip' });
    bus.emit('graph:changed');
  });

  $('#insp-edge-delete').addEventListener('click', () => {
    store.mutate((g) => removeEdges(g, [edge.id]), { reason: 'delete' });
    store.clearSelection();
    bus.emit('graph:changed');
  });
}

function renderMultiInspector(host, count) {
  host.innerHTML = `
    <p class="empty">${count} steps selected</p>
    <div class="field">
      <label>Align</label>
      <button class="ghost" data-align="left">Left</button>
      <button class="ghost" data-align="center">Centre</button>
      <button class="ghost" data-align="top">Top</button>
    </div>
    <div class="field">
      <label>Arrange</label>
      <button class="ghost" data-space="v">Space vertically</button>
      <button class="ghost" data-space="h">Space horizontally</button>
    </div>
    <button class="ghost" id="insp-delete-many">Delete selected</button>`;

  host.querySelectorAll('[data-align]').forEach((button) => {
    button.addEventListener('click', () => alignSelection(button.dataset.align));
  });
  host.querySelectorAll('[data-space]').forEach((button) => {
    button.addEventListener('click', () => distributeSelection(button.dataset.space));
  });
  $('#insp-delete-many').addEventListener('click', () => {
    const sel = store.state.selection;
    store.mutate((g) => {
      removeNodes(g, sel.nodes);
      removeEdges(g, sel.edges);
    }, { reason: 'delete' });
    store.clearSelection();
    bus.emit('graph:changed');
  });
}

function selectedNodes(graph) {
  const ids = new Set(store.state.selection.nodes);
  return graph.nodes.filter((n) => ids.has(n.id));
}

function alignSelection(mode) {
  store.mutate((graph) => {
    const nodes = selectedNodes(graph);
    if (nodes.length < 2) return;
    const box = bounds(nodes);
    for (const node of nodes) {
      if (mode === 'left') node.x = box.x;
      if (mode === 'center') node.x = box.x + (box.w - node.w) / 2;
      if (mode === 'top') node.y = box.y;
      node.x = Math.round(node.x);
      node.y = Math.round(node.y);
    }
  }, { reason: 'align' });
  bus.emit('graph:changed');
}

function distributeSelection(axis) {
  store.mutate((graph) => {
    const nodes = selectedNodes(graph);
    if (nodes.length < 2) return;
    const vertical = axis === 'v';
    nodes.sort((a, b) => (vertical ? a.y - b.y : a.x - b.x));
    const gap = 48;
    let cursor = vertical ? nodes[0].y : nodes[0].x;
    for (const node of nodes) {
      if (vertical) {
        node.y = Math.round(cursor);
        cursor += node.h + gap;
      } else {
        node.x = Math.round(cursor);
        cursor += node.w + gap;
      }
    }
  }, { reason: 'distribute' });
  bus.emit('graph:changed');
}

/**
 * Text inputs mutate per keystroke without pushing history each time. One
 * snapshot is taken lazily on the first keystroke of an editing session — not
 * on focus, which would strand an empty undo step whenever a field is focused
 * and left alone (as happens right after a step is created).
 */
function bindLive(input, apply) {
  if (!input) return;
  let snapshotted = false;
  const reset = () => { snapshotted = false; };
  input.addEventListener('focus', reset);
  input.addEventListener('blur', reset);
  input.addEventListener('input', (e) => {
    if (!snapshotted) {
      store.pushHistory();
      snapshotted = true;
    }
    apply(e.target.value);
  });
}

// --------------------------------------------------------------------------
// checks panel
// --------------------------------------------------------------------------

function renderChecks() {
  const host = $('#checks');
  const badge = $('#checks-count');
  if (!host) return;

  const errors = currentIssues.filter((i) => i.level === 'error').length;
  badge.textContent = currentIssues.length || '';
  badge.classList.toggle('show', currentIssues.length > 0);
  badge.classList.toggle('has-error', errors > 0);

  if (!currentIssues.length) {
    host.innerHTML = '<p class="empty">No structural problems found.</p>';
    return;
  }

  host.innerHTML = currentIssues
    .slice()
    .sort((a, b) => severityRank(b.level) - severityRank(a.level))
    .map((issue, i) => `
      <div class="issue ${issue.level}" data-issue="${i}">
        <span class="dot"></span><span>${escapeHtml(issue.message)}</span>
      </div>`)
    .join('');

  const sorted = currentIssues.slice().sort((a, b) => severityRank(b.level) - severityRank(a.level));
  host.querySelectorAll('[data-issue]').forEach((el) => {
    el.addEventListener('click', () => {
      const issue = sorted[Number(el.dataset.issue)];
      if (issue?.nodes.length) {
        store.select({ nodes: issue.nodes });
        focusNodes(issue.nodes);
      }
    });
  });
}

// --------------------------------------------------------------------------
// assistant panel
// --------------------------------------------------------------------------

function buildModeSwitch() {
  const host = $('#mode-switch');
  host.innerHTML = Object.entries(MODES)
    .map(([key, mode]) => `<button type="button" data-mode="${key}"${key === activeMode ? ' class="is-active"' : ''}>${mode.label}</button>`)
    .join('');
  host.querySelectorAll('[data-mode]').forEach((button) => {
    button.addEventListener('click', () => setMode(button.dataset.mode));
  });
  setMode(activeMode);
}

function setMode(mode) {
  activeMode = mode;
  document.querySelectorAll('#mode-switch [data-mode]').forEach((b) => {
    b.classList.toggle('is-active', b.dataset.mode === mode);
  });
  $('#mode-hint').textContent = MODES[mode].hint;
  $('#ai-prompt').placeholder = MODES[mode].placeholder;
}

async function runAssistant() {
  const prompt = $('#ai-prompt').value.trim();
  if (!prompt) {
    $('#ai-prompt').focus();
    return;
  }

  const button = $('#btn-assist');
  const cancelButton = $('#btn-assist-cancel');
  const status = $('#ai-status');
  const output = $('#ai-output');

  inflight = new AbortController();
  button.disabled = true;
  cancelButton.hidden = false;
  status.className = 'status-dot busy';
  output.innerHTML = '<div class="ai-note">Thinking…</div>';

  try {
    const result = await assist({
      mode: activeMode,
      prompt,
      graph: store.state.graph,
      signal: inflight.signal,
    });

    renderAssistantResult(result);
    if (result.graph) applyAssistantGraph(result.graph);
    status.className = `status-dot ${result.source === 'claude' ? 'live' : 'local'}`;
  } catch (error) {
    if (error.name === 'AbortError') {
      output.innerHTML = '<div class="ai-note">Cancelled.</div>';
    } else {
      output.innerHTML = `<div class="ai-note error">${escapeHtml(error.message)}</div>`;
    }
    status.className = 'status-dot';
  } finally {
    inflight = null;
    button.disabled = false;
    cancelButton.hidden = true;
  }
}

function renderAssistantResult(result) {
  const output = $('#ai-output');
  const parts = [];

  if (result.message) {
    const note = result.source === 'heuristic'
      ? `${result.message}\n\n(Generated locally — set ANTHROPIC_API_KEY to use Claude.)`
      : result.message;
    parts.push(`<div class="ai-note">${escapeHtml(note)}</div>`);
  }

  for (const [i, finding] of (result.findings || []).entries()) {
    parts.push(`
      <div class="finding" data-finding="${i}">
        <h4><span class="sev ${escapeHtml(finding.severity)}">${escapeHtml(finding.severity)}</span>${escapeHtml(finding.title)}</h4>
        <p>${escapeHtml(finding.detail)}</p>
      </div>`);
  }

  output.innerHTML = parts.join('');
  output.querySelectorAll('[data-finding]').forEach((el) => {
    el.addEventListener('click', () => {
      const finding = result.findings[Number(el.dataset.finding)];
      const ids = (finding.nodeIds || []).filter((id) => store.state.graph.nodes.some((n) => n.id === id));
      if (ids.length) {
        store.select({ nodes: ids });
        focusNodes(ids);
      }
    });
  });
}

function applyAssistantGraph(incoming) {
  const previous = store.state.graph;
  const positions = new Map(previous.nodes.map((n) => [n.id, n]));
  let addedNodes = 0;

  const next = clone(incoming);
  next.id = previous.id;
  for (const node of next.nodes) {
    const old = positions.get(node.id);
    if (old) {
      node.x = old.x;
      node.y = old.y;
      node.w = old.w;
      node.h = old.h;
    } else {
      addedNodes += 1;
    }
  }

  // New structure means the old coordinates no longer tell a clean story.
  if (addedNodes || !previous.nodes.length) layout(next, { direction: store.state.direction });

  store.replaceGraph(next, { reason: 'assist' });
  bus.emit('graph:changed');
  if (addedNodes || !previous.nodes.length) fitToScreen();
  toast(`Applied · ${next.nodes.length} steps, ${next.edges.length} connections · Ctrl+Z to undo`);
}

// --------------------------------------------------------------------------
// view helpers
// --------------------------------------------------------------------------

function fitToScreen(nodes = store.state.graph.nodes) {
  if (!nodes.length) return;
  const box = bounds(nodes);
  const rect = renderer.svg.getBoundingClientRect();
  const pad = 64;
  const k = Math.min(
    1.4,
    Math.max(0.25, Math.min((rect.width - pad * 2) / box.w, (rect.height - pad * 2) / box.h)),
  );
  store.setView({
    k,
    x: rect.width / 2 - (box.x + box.w / 2) * k,
    y: rect.height / 2 - (box.y + box.h / 2) * k,
  });
}

function focusNodes(ids) {
  const nodes = store.state.graph.nodes.filter((n) => ids.includes(n.id));
  if (nodes.length) fitToScreen(nodes);
}

function runLayout() {
  store.mutate((graph) => layout(graph, { direction: store.state.direction }), { reason: 'layout' });
  bus.emit('graph:changed');
  fitToScreen();
}

// --------------------------------------------------------------------------
// import / export
// --------------------------------------------------------------------------

function download(filename, content, mime) {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function slug(name) {
  return String(name || 'workflow').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'workflow';
}

/** Build a self-contained SVG: computed colours inlined, chrome removed. */
function exportableSvg() {
  const box = bounds(store.state.graph.nodes);
  if (!box.w && !box.h) return null;
  const pad = 32;

  const copy = renderer.svg.cloneNode(true);
  const originals = renderer.svg.querySelectorAll('*');
  const clones = copy.querySelectorAll('*');
  const props = ['fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'font-family', 'font-size', 'font-weight'];
  for (let i = 0; i < originals.length; i += 1) {
    const computed = getComputedStyle(originals[i]);
    for (const prop of props) {
      const value = computed.getPropertyValue(prop);
      if (value) clones[i].setAttribute(prop, value.trim());
    }
    clones[i].removeAttribute('style');
  }

  const edgeColor = getComputedStyle(document.documentElement).getPropertyValue('--edge').trim();
  copy.querySelectorAll('marker path').forEach((p) => p.setAttribute('fill', edgeColor));
  copy.querySelectorAll('.grid, .ports, .layer-overlay, .edge-hit').forEach((el) => el.remove());
  copy.querySelector('.viewport')?.removeAttribute('transform');

  copy.setAttribute('viewBox', `${box.x - pad} ${box.y - pad} ${box.w + pad * 2} ${box.h + pad * 2}`);
  copy.setAttribute('width', box.w + pad * 2);
  copy.setAttribute('height', box.h + pad * 2);

  const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
  const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  rect.setAttribute('x', box.x - pad);
  rect.setAttribute('y', box.y - pad);
  rect.setAttribute('width', box.w + pad * 2);
  rect.setAttribute('height', box.h + pad * 2);
  rect.setAttribute('fill', bg);
  copy.insertBefore(rect, copy.firstChild);

  return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(copy)}`;
}

async function exportPng() {
  const svgText = exportableSvg();
  if (!svgText) return toast('Nothing to export yet.');
  const image = new Image();
  const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText)}`;
  await new Promise((resolve, reject) => {
    image.onload = resolve;
    image.onerror = () => reject(new Error('Could not rasterise the diagram'));
    image.src = url;
  });
  const scale = 2;
  const canvas = document.createElement('canvas');
  canvas.width = image.width * scale;
  canvas.height = image.height * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  ctx.drawImage(image, 0, 0);
  canvas.toBlob((blob) => {
    if (blob) download(`${slug(store.state.graph.name)}.png`, blob);
  }, 'image/png');
  return undefined;
}

function openTextDialog({ title, action }) {
  const dialog = $('#text-dialog');
  $('#text-dialog-title').textContent = title;
  $('#text-dialog-body').value = '';
  dialog.showModal();
  dialog.addEventListener('close', function handler() {
    dialog.removeEventListener('close', handler);
    if (dialog.returnValue === 'ok') action($('#text-dialog-body').value);
  });
}

function handleFileAction(action) {
  const { graph } = store.state;
  switch (action) {
    case 'new':
      store.replaceGraph(emptyGraph('Untitled workflow'));
      bus.emit('graph:changed');
      break;
    case 'sample':
      store.replaceGraph(sampleWorkflow());
      bus.emit('graph:changed');
      fitToScreen();
      break;
    case 'import-json':
      $('#file-input').click();
      break;
    case 'import-mermaid':
      openTextDialog({
        title: 'Paste a Mermaid flowchart',
        action: (text) => {
          if (!text.trim()) return;
          const imported = fromMermaid(text);
          if (!imported.nodes.length) return toast('No nodes found in that Mermaid source.');
          layout(imported, { direction: store.state.direction });
          store.replaceGraph(imported);
          bus.emit('graph:changed');
          fitToScreen();
          return toast(`Imported ${imported.nodes.length} steps.`);
        },
      });
      break;
    case 'export-json':
      download(`${slug(graph.name)}.json`, JSON.stringify(graph, null, 2), 'application/json');
      break;
    case 'export-mermaid':
      download(
        `${slug(graph.name)}.mmd`,
        toMermaid(graph, { direction: store.state.direction === 'LR' ? 'LR' : 'TD' }),
        'text/plain',
      );
      break;
    case 'export-svg': {
      const svgText = exportableSvg();
      if (!svgText) return toast('Nothing to export yet.');
      download(`${slug(graph.name)}.svg`, svgText, 'image/svg+xml');
      break;
    }
    case 'export-png':
      exportPng().catch((error) => toast(error.message));
      break;
    default:
      break;
  }
  return undefined;
}

// --------------------------------------------------------------------------
// chrome
// --------------------------------------------------------------------------

function renderStatus(reason) {
  const { graph, view } = store.state;
  $('#stat-counts').textContent = `${graph.nodes.length} steps · ${graph.edges.length} connections`;
  $('#stat-zoom').textContent = `${Math.round(view.k * 100)}%`;
  $('#btn-undo').disabled = !store.canUndo();
  $('#btn-redo').disabled = !store.canRedo();
  if (reason === 'saved') {
    $('#stat-save').textContent = `saved ${new Date().toLocaleTimeString()}`;
  } else if (store.state.dirty) {
    $('#stat-save').textContent = 'editing…';
  }
}

let toastTimer;
function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
}

function showTab(name) {
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('is-active', t.dataset.tab === name));
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('is-active', p.dataset.panel === name));
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

function wireChrome() {
  $('#doc-name').value = store.state.graph.name;
  $('#doc-name').addEventListener('input', (e) => {
    store.mutate((g) => { g.name = e.target.value; }, { history: false, reason: 'rename-doc', silent: true });
  });

  $('#btn-undo').addEventListener('click', () => { store.undo(); bus.emit('graph:changed'); });
  $('#btn-redo').addEventListener('click', () => { store.redo(); bus.emit('graph:changed'); });
  $('#btn-layout').addEventListener('click', runLayout);
  $('#btn-fit').addEventListener('click', () => fitToScreen());

  const direction = $('#sel-direction');
  direction.value = store.state.direction;
  direction.addEventListener('change', () => {
    store.setDirection(direction.value);
    runLayout();
  });

  const fileButton = $('#btn-file');
  const fileMenu = $('#file-menu');
  fileButton.addEventListener('click', (e) => {
    e.stopPropagation();
    fileMenu.hidden = !fileMenu.hidden;
    fileButton.setAttribute('aria-expanded', String(!fileMenu.hidden));
  });
  document.addEventListener('click', () => { fileMenu.hidden = true; });
  fileMenu.addEventListener('click', (e) => {
    const action = e.target.closest('button')?.dataset.action;
    if (action) {
      fileMenu.hidden = true;
      handleFileAction(action);
    }
  });

  $('#file-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    e.target.value = '';
    try {
      const graph = file.name.endsWith('.json')
        ? normalize(JSON.parse(text))
        : fromMermaid(text, { name: file.name.replace(/\.[^.]+$/, '') });
      if (!graph.nodes.length) return toast('That file had no steps in it.');
      if (!graph.nodes.some((n) => n.x || n.y)) layout(graph, { direction: store.state.direction });
      store.replaceGraph(graph);
      bus.emit('graph:changed');
      fitToScreen();
      return toast(`Imported ${graph.nodes.length} steps.`);
    } catch (error) {
      return toast(`Could not read that file: ${error.message}`);
    }
  });

  $('#btn-theme').addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('flowforge:theme', next); } catch { /* ignore */ }
  });

  document.querySelectorAll('.tab').forEach((tab) => {
    tab.addEventListener('click', () => showTab(tab.dataset.tab));
  });

  $('#btn-assist').addEventListener('click', runAssistant);
  $('#btn-assist-cancel').addEventListener('click', () => inflight?.abort());
  $('#ai-prompt').addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') runAssistant();
  });

  window.addEventListener('keydown', (e) => {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    if (e.metaKey || e.ctrlKey) return;
    if (e.key.toLowerCase() === 'l') { e.preventDefault(); runLayout(); }
    if (e.key.toLowerCase() === 'f') { e.preventDefault(); fitToScreen(); }
  });

  window.addEventListener('beforeunload', () => store.save());
  window.addEventListener('resize', () => renderer.applyView(store.state.view));
}

async function pollAssistantStatus() {
  const status = await assistantStatus();
  const dot = $('#ai-status');
  if (status.available) {
    dot.className = 'status-dot live';
    dot.title = `Claude assistant ready (${status.model})`;
  } else {
    dot.className = 'status-dot local';
    dot.title = status.offline
      ? 'Server unreachable — assistant disabled'
      : 'No ANTHROPIC_API_KEY set — using the local heuristic planner';
  }
}

// --------------------------------------------------------------------------
// boot
// --------------------------------------------------------------------------

try {
  const theme = localStorage.getItem('flowforge:theme');
  if (theme) document.documentElement.dataset.theme = theme;
} catch { /* ignore */ }

buildPalette();
buildModeSwitch();
wireChrome();
currentIssues = lint(store.state.graph);
renderChecks();
renderer.render(store.state, { issuesByNode: worstByNode(currentIssues) });
if (!saved) fitToScreen();
pollAssistantStatus();
