import test from 'node:test';
import assert from 'node:assert/strict';

import { fromMermaid, toMermaid } from '../src/mermaid.js';
import { sampleWorkflow } from '../src/sample.js';

test('exports a flowchart header, shaped nodes and labelled edges', () => {
  const text = toMermaid(sampleWorkflow());
  assert.match(text, /^flowchart TD/);
  assert.match(text, /start\(\["Refund requested"\]\)/);
  assert.match(text, /eligible\{"Within refund window\?"\}/);
  assert.match(text, /eligible -->\|"yes"\| amount/);
});

test('round-trips structure through Mermaid', () => {
  const original = sampleWorkflow();
  const back = fromMermaid(toMermaid(original));

  assert.equal(back.nodes.length, original.nodes.length);
  assert.equal(back.edges.length, original.edges.length);

  const byId = new Map(back.nodes.map((n) => [n.id, n]));
  assert.equal(byId.get('eligible').type, 'decision');
  assert.equal(byId.get('start').type, 'start');
  assert.equal(byId.get('done').type, 'end');
  assert.equal(byId.get('intake').text, 'Collect order ID and reason');

  const branch = back.edges.find((e) => e.from === 'eligible' && e.to === 'decline');
  assert.equal(branch.label, 'no');
});

test('imports hand-written Mermaid, including chains and dash labels', () => {
  const graph = fromMermaid(`
    flowchart LR
      %% a comment
      A([Start]) --> B[Fetch record] --> C{Found?}
      C -- yes --> D[/Return payload/]
      C -->|no| E((End))
      D --> E
  `);

  assert.equal(graph.nodes.length, 5);
  assert.equal(graph.nodes.find((n) => n.id === 'C').type, 'decision');
  assert.equal(graph.nodes.find((n) => n.id === 'D').type, 'io');
  assert.equal(graph.nodes.find((n) => n.id === 'E').type, 'end');
  assert.equal(graph.edges.find((e) => e.from === 'C' && e.to === 'D').label, 'yes');
  assert.equal(graph.edges.find((e) => e.from === 'C' && e.to === 'E').label, 'no');
});

test('ignores subgraph and styling directives instead of turning them into nodes', () => {
  const graph = fromMermaid(`
    flowchart TD
      subgraph Billing
      A[Charge card] --> B[Record ledger entry]
      end
      classDef warn fill:#f00
      style A stroke:#333
  `);
  const ids = graph.nodes.map((n) => n.id).sort();
  assert.deepEqual(ids, ['A', 'B']);
});

test('escapes quotes so exported labels stay parseable', () => {
  const graph = fromMermaid('flowchart TD\n  A["Say \\"hello\\""] --> B[Done]');
  const exported = toMermaid(graph);
  assert.ok(!/[^#]"[^"]*"[^"]*"/.test(exported.split('\n')[1] || ''), 'no stray unescaped quotes');
  assert.match(exported, /#quot;|A\[/);
});
