/**
 * Structural checks on a workflow. These are deterministic and run locally on
 * every edit — the assistant's review is a separate, slower, opinion-based
 * pass (see the "Review" mode in the AI panel).
 */

export function lint(graph) {
  const issues = [];
  const add = (level, message, nodes = []) => issues.push({ level, message, nodes });

  if (!graph.nodes.length) return issues;

  const outDeg = new Map(graph.nodes.map((n) => [n.id, 0]));
  const inDeg = new Map(graph.nodes.map((n) => [n.id, 0]));
  const adjacency = new Map(graph.nodes.map((n) => [n.id, []]));
  for (const e of graph.edges) {
    if (outDeg.has(e.from)) outDeg.set(e.from, outDeg.get(e.from) + 1);
    if (inDeg.has(e.to)) inDeg.set(e.to, inDeg.get(e.to) + 1);
    if (adjacency.has(e.from)) adjacency.get(e.from).push(e.to);
  }

  const starts = graph.nodes.filter((n) => n.type === 'start');
  const ends = graph.nodes.filter((n) => n.type === 'end');

  if (!starts.length) add('error', 'No Start node — the workflow has no entry point.');
  if (starts.length > 1) {
    add('warn', `${starts.length} Start nodes. Most readers expect exactly one.`, starts.map((n) => n.id));
  }
  if (!ends.length) add('warn', 'No End node — it is unclear where the workflow finishes.');

  // Reachability from every start node.
  if (starts.length) {
    const seen = new Set(starts.map((n) => n.id));
    const queue = [...seen];
    while (queue.length) {
      const id = queue.shift();
      for (const next of adjacency.get(id) || []) {
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
    const orphans = graph.nodes.filter((n) => !seen.has(n.id));
    if (orphans.length) {
      add(
        'warn',
        `${orphans.length} step${orphans.length > 1 ? 's are' : ' is'} unreachable from Start.`,
        orphans.map((n) => n.id),
      );
    }
  }

  for (const node of graph.nodes) {
    const out = outDeg.get(node.id);
    const inn = inDeg.get(node.id);

    if (node.type === 'decision' && out < 2) {
      add('warn', `Decision "${node.text}" has ${out} outgoing branch${out === 1 ? '' : 'es'}; a decision needs at least 2.`, [node.id]);
    }
    if (node.type !== 'end' && out === 0) {
      add('warn', `"${node.text}" is a dead end — nothing follows it.`, [node.id]);
    }
    if (node.type === 'end' && out > 0) {
      add('error', `End node "${node.text}" has outgoing edges.`, [node.id]);
    }
    if (node.type !== 'start' && inn === 0) {
      add('warn', `"${node.text}" has no incoming edge.`, [node.id]);
    }
    if (node.type === 'start' && inn > 0) {
      add('warn', `Start node "${node.text}" has incoming edges.`, [node.id]);
    }
    if (!String(node.text || '').trim()) {
      add('warn', 'A step has no label.', [node.id]);
    }
  }

  for (const node of graph.nodes.filter((n) => n.type === 'decision')) {
    const branches = graph.edges.filter((e) => e.from === node.id);
    if (branches.length >= 2 && branches.some((e) => !String(e.label || '').trim())) {
      add('info', `Branches out of "${node.text}" are not all labelled.`, [node.id]);
    }
  }

  if (hasCycle(graph, adjacency)) {
    add('info', 'The workflow contains a loop. That may be intentional (retries, polling).');
  }

  return issues;
}

function hasCycle(graph, adjacency) {
  const state = new Map();
  for (const root of graph.nodes) {
    if (state.get(root.id)) continue;
    const stack = [{ id: root.id, i: 0 }];
    state.set(root.id, 1);
    while (stack.length) {
      const frame = stack[stack.length - 1];
      const next = adjacency.get(frame.id) || [];
      if (frame.i >= next.length) {
        state.set(frame.id, 2);
        stack.pop();
        continue;
      }
      const child = next[frame.i++];
      const s = state.get(child) || 0;
      if (s === 1) return true;
      if (s === 0) {
        state.set(child, 1);
        stack.push({ id: child, i: 0 });
      }
    }
  }
  return false;
}
