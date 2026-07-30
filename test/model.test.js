import test from 'node:test';
import assert from 'node:assert/strict';

import { connect, emptyGraph, makeEdge, makeNode, normalize, removeNodes, toSpec } from '../src/graph.js';
import { layout } from '../src/layout.js';
import { lint } from '../src/lint.js';

function chain(...types) {
  const graph = emptyGraph('t');
  const nodes = types.map((type, i) => makeNode(type, { id: `n${i}`, text: `${type} ${i}` }));
  graph.nodes.push(...nodes);
  for (let i = 0; i < nodes.length - 1; i += 1) {
    graph.edges.push(makeEdge(nodes[i].id, nodes[i + 1].id));
  }
  return graph;
}

test('connect refuses self-links and duplicates', () => {
  const graph = chain('start', 'task', 'end');
  assert.equal(connect(graph, 'n0', 'n0'), null);
  assert.equal(connect(graph, 'n0', 'n1'), null, 'duplicate edge rejected');
  assert.equal(connect(graph, 'n0', 'missing'), null);
  assert.ok(connect(graph, 'n0', 'n2'));
  assert.equal(graph.edges.length, 3);
});

test('removeNodes drops the edges that referenced them', () => {
  const graph = chain('start', 'task', 'end');
  removeNodes(graph, ['n1']);
  assert.equal(graph.nodes.length, 2);
  assert.equal(graph.edges.length, 0);
});

test('normalize repairs loose input', () => {
  const graph = normalize({
    nodes: [
      { id: 'a', type: 'nonsense', label: 'Legacy label' },
      { id: 'a', type: 'task', text: 'duplicate id' },
      { id: 'b', type: 'end', text: 'Done' },
    ],
    edges: [
      { source: 'a', target: 'b' },
      { from: 'a', to: 'b' },
      { from: 'a', to: 'ghost' },
      { from: 'a', to: 'a' },
    ],
  });

  assert.equal(graph.nodes.length, 2, 'duplicate ids collapse');
  assert.equal(graph.nodes[0].type, 'task', 'unknown types become tasks');
  assert.equal(graph.nodes[0].text, 'Legacy label', 'label falls back to text');
  assert.equal(graph.edges.length, 1, 'dedupes, drops dangling and self edges');
  assert.equal(graph.edges[0].from, 'a');
});

test('toSpec strips geometry but keeps structure', () => {
  const graph = chain('start', 'task', 'end');
  const spec = toSpec(graph);
  assert.equal(spec.nodes.length, 3);
  assert.ok(!('x' in spec.nodes[0]));
  assert.deepEqual(spec.edges[0], { from: 'n0', to: 'n1' });
});

test('layout ranks a chain top to bottom without overlaps', () => {
  const graph = chain('start', 'task', 'task', 'end');
  layout(graph, { direction: 'TB' });
  for (let i = 0; i < graph.nodes.length - 1; i += 1) {
    const a = graph.nodes[i];
    const b = graph.nodes[i + 1];
    assert.ok(b.y > a.y + a.h, `node ${i + 1} sits below node ${i}`);
  }
});

test('layout switches axis for LR', () => {
  const graph = chain('start', 'task', 'end');
  layout(graph, { direction: 'LR' });
  assert.ok(graph.nodes[1].x > graph.nodes[0].x + graph.nodes[0].w);
});

test('layout terminates on a cyclic graph', () => {
  const graph = chain('start', 'task', 'task', 'end');
  graph.edges.push(makeEdge('n2', 'n1', { label: 'retry' }));
  layout(graph);
  assert.ok(graph.nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y)));
});

test('lint is quiet on a well-formed workflow', () => {
  const graph = emptyGraph('ok');
  graph.nodes.push(
    makeNode('start', { id: 's', text: 'Start' }),
    makeNode('decision', { id: 'd', text: 'Approved?' }),
    makeNode('task', { id: 't', text: 'Ship it' }),
    makeNode('end', { id: 'e', text: 'Done' }),
  );
  graph.edges.push(
    makeEdge('s', 'd'),
    makeEdge('d', 't', { label: 'yes' }),
    makeEdge('d', 'e', { label: 'no' }),
    makeEdge('t', 'e'),
  );
  assert.deepEqual(lint(graph), []);
});

test('lint reports missing start, dead ends and thin decisions', () => {
  const graph = emptyGraph('bad');
  graph.nodes.push(
    makeNode('task', { id: 'a', text: 'Orphan' }),
    makeNode('decision', { id: 'd', text: 'Maybe?' }),
  );
  graph.edges.push(makeEdge('a', 'd'));

  const messages = lint(graph).map((i) => i.message).join('\n');
  assert.match(messages, /No Start node/);
  assert.match(messages, /outgoing branch/);
  assert.match(messages, /dead end/);
});
