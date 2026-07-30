/**
 * Layered ("Sugiyama-lite") auto-layout.
 *
 * 1. break cycles by marking back edges found during a DFS
 * 2. rank nodes by longest path from a source
 * 3. order nodes inside each rank with a few barycenter sweeps
 * 4. assign coordinates, centring each rank on the diagram axis
 *
 * Good enough for the workflow-sized graphs this editor deals with, and it has
 * no dependencies, which keeps the whole frontend build-step-free.
 */

const DEFAULTS = {
  direction: 'TB', // 'TB' (top to bottom) or 'LR' (left to right)
  nodeGap: 44, // gap between siblings in the same rank
  rankGap: 82, // gap between ranks
  sweeps: 6,
  origin: { x: 80, y: 80 },
};

function classifyEdges(graph) {
  const out = new Map(graph.nodes.map((n) => [n.id, []]));
  for (const e of graph.edges) {
    if (out.has(e.from) && out.has(e.to)) out.get(e.from).push(e);
  }

  const state = new Map(); // 0 = unvisited, 1 = on stack, 2 = done
  const back = new Set();

  for (const root of graph.nodes) {
    if (state.get(root.id)) continue;
    // Iterative DFS: workflow graphs can be deep and recursion is avoidable.
    const stack = [{ id: root.id, i: 0 }];
    state.set(root.id, 1);
    while (stack.length) {
      const frame = stack[stack.length - 1];
      const edges = out.get(frame.id) || [];
      if (frame.i >= edges.length) {
        state.set(frame.id, 2);
        stack.pop();
        continue;
      }
      const edge = edges[frame.i++];
      const next = state.get(edge.to) || 0;
      if (next === 1) back.add(edge.id); // points at an ancestor: cycle
      else if (next === 0) {
        state.set(edge.to, 1);
        stack.push({ id: edge.to, i: 0 });
      }
    }
  }

  return { back, forward: graph.edges.filter((e) => !back.has(e.id)) };
}

function rankNodes(graph, forward) {
  const indegree = new Map(graph.nodes.map((n) => [n.id, 0]));
  const out = new Map(graph.nodes.map((n) => [n.id, []]));
  for (const e of forward) {
    if (!indegree.has(e.from) || !indegree.has(e.to)) continue;
    indegree.set(e.to, indegree.get(e.to) + 1);
    out.get(e.from).push(e.to);
  }

  const rank = new Map(graph.nodes.map((n) => [n.id, 0]));
  const queue = graph.nodes.filter((n) => indegree.get(n.id) === 0).map((n) => n.id);
  const order = [];
  while (queue.length) {
    const id = queue.shift();
    order.push(id);
    for (const next of out.get(id)) {
      rank.set(next, Math.max(rank.get(next), rank.get(id) + 1));
      indegree.set(next, indegree.get(next) - 1);
      if (indegree.get(next) === 0) queue.push(next);
    }
  }
  // Anything left is inside a cycle the DFS could not fully unwind; park it
  // one rank below its earliest predecessor so it still lands somewhere sane.
  for (const n of graph.nodes) {
    if (!order.includes(n.id) && indegree.get(n.id) > 0) {
      const preds = forward.filter((e) => e.to === n.id).map((e) => rank.get(e.from) ?? 0);
      rank.set(n.id, preds.length ? Math.max(...preds) + 1 : 0);
    }
  }
  return rank;
}

function orderRanks(graph, rank, forward, sweeps) {
  const ranks = [];
  for (const n of graph.nodes) {
    const r = rank.get(n.id) ?? 0;
    (ranks[r] ||= []).push(n.id);
  }
  for (let i = 0; i < ranks.length; i += 1) ranks[i] ||= [];

  const preds = new Map(graph.nodes.map((n) => [n.id, []]));
  const succs = new Map(graph.nodes.map((n) => [n.id, []]));
  for (const e of forward) {
    if (!preds.has(e.to) || !succs.has(e.from)) continue;
    preds.get(e.to).push(e.from);
    succs.get(e.from).push(e.to);
  }

  const positionOf = () => {
    const pos = new Map();
    ranks.forEach((ids) => ids.forEach((id, i) => pos.set(id, i)));
    return pos;
  };

  for (let sweep = 0; sweep < sweeps; sweep += 1) {
    const downward = sweep % 2 === 0;
    const pos = positionOf();
    const indices = ranks.map((_, i) => i);
    if (!downward) indices.reverse();

    for (const r of indices) {
      const neighbours = downward ? preds : succs;
      const scored = ranks[r].map((id, i) => {
        const ns = neighbours.get(id) || [];
        const values = ns.map((m) => pos.get(m)).filter((v) => v !== undefined);
        const bary = values.length
          ? values.reduce((a, b) => a + b, 0) / values.length
          : pos.get(id) ?? i;
        return { id, bary, tie: i };
      });
      scored.sort((a, b) => a.bary - b.bary || a.tie - b.tie);
      ranks[r] = scored.map((s) => s.id);
    }
  }

  return ranks;
}

export function layout(graph, options = {}) {
  const opts = { ...DEFAULTS, ...options };
  if (!graph.nodes.length) return graph;

  const { forward } = classifyEdges(graph);
  const rank = rankNodes(graph, forward);
  const ranks = orderRanks(graph, rank, forward, opts.sweeps);

  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const horizontal = opts.direction === 'LR';

  // "along" runs across a rank, "depth" advances from rank to rank.
  const alongOf = (n) => (horizontal ? n.h : n.w);
  const depthOf = (n) => (horizontal ? n.w : n.h);

  const spans = ranks.map((ids) => {
    const nodes = ids.map((id) => byId.get(id)).filter(Boolean);
    const along = nodes.reduce((sum, n) => sum + alongOf(n), 0)
      + Math.max(0, nodes.length - 1) * opts.nodeGap;
    const depth = nodes.reduce((max, n) => Math.max(max, depthOf(n)), 0);
    return { nodes, along, depth };
  });

  const widest = Math.max(...spans.map((s) => s.along), 0);
  let depthCursor = horizontal ? opts.origin.x : opts.origin.y;

  for (const span of spans) {
    if (!span.nodes.length) continue;
    let alongCursor = (horizontal ? opts.origin.y : opts.origin.x) + (widest - span.along) / 2;
    for (const node of span.nodes) {
      if (horizontal) {
        node.x = depthCursor + (span.depth - node.w) / 2;
        node.y = Math.round(alongCursor);
      } else {
        node.x = Math.round(alongCursor);
        node.y = depthCursor + (span.depth - node.h) / 2;
      }
      alongCursor += alongOf(node) + opts.nodeGap;
    }
    depthCursor += span.depth + opts.rankGap;
  }

  for (const node of graph.nodes) {
    node.x = Math.round(node.x);
    node.y = Math.round(node.y);
  }

  return graph;
}
