import test from 'node:test';
import assert from 'node:assert/strict';

import { heuristicExtend, heuristicGenerate, heuristicReview } from '../server/heuristic.js';
import { normalize } from '../src/graph.js';
import { lint } from '../src/lint.js';
import { createServer } from '../server/server.js';

test('the offline planner turns prose into a connected workflow', () => {
  const plan = heuristicGenerate(
    'Collect the applicant details\nRun a credit check\nIs the score above 700?\nSend the offer email',
  );
  const graph = normalize(plan);

  assert.ok(graph.nodes.length >= 5);
  assert.equal(graph.nodes[0].type, 'start');
  assert.ok(graph.nodes.some((n) => n.type === 'decision'), 'a question becomes a decision');
  assert.ok(graph.nodes.some((n) => n.type === 'io'), 'sending an email becomes an io step');
  assert.ok(graph.nodes.some((n) => n.type === 'end'));

  // The point of the fallback is a usable graph, so it must at least be wired up.
  const issues = lint(graph).filter((i) => i.level === 'error');
  assert.deepEqual(issues, [], 'no structural errors');
});

test('the offline planner appends to an existing workflow', () => {
  const base = heuristicGenerate('Receive order\nShip order');
  const extended = heuristicExtend('Send a tracking email', base);
  assert.ok(extended.nodes.length > base.nodes.length);
  assert.ok(extended.edges.length > base.edges.length);
});

test('the offline reviewer reports structural findings', () => {
  const findings = heuristicReview({
    nodes: [{ id: 'a', type: 'task', text: 'Lonely step' }],
    edges: [],
  }).findings;
  assert.ok(findings.length > 0);
  assert.ok(findings.some((f) => f.severity === 'blocker'));
});

async function withServer(fn) {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('GET /api/status reports whether Claude is configured', async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/api/status`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.available, Boolean(process.env.ANTHROPIC_API_KEY));
    assert.equal(body.fallback, 'heuristic');
  });
});

test('POST /api/assist falls back to the local planner without a key', async (t) => {
  if (process.env.ANTHROPIC_API_KEY) {
    t.skip('ANTHROPIC_API_KEY is set — this test covers the offline path');
    return;
  }
  await withServer(async (base) => {
    const res = await fetch(`${base}/api/assist`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'generate', prompt: 'Take the order\nCook the food\nDeliver it' }),
    });
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.source, 'heuristic');
    assert.ok(body.graph.nodes.length >= 4);
  });
});

test('POST /api/assist rejects an empty prompt', async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/api/assist`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'generate', prompt: '   ' }),
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).ok, false);
  });
});

test('static serving is scoped to the app shell and asset directories', async () => {
  await withServer(async (base) => {
    assert.equal((await fetch(`${base}/`)).status, 200);
    assert.equal((await fetch(`${base}/src/main.js`)).status, 200);
    assert.equal((await fetch(`${base}/public/styles.css`)).status, 200);
    assert.equal((await fetch(`${base}/package.json`)).status, 404);
    assert.equal((await fetch(`${base}/server/claude.js`)).status, 404);
    assert.equal((await fetch(`${base}/src/../package.json`)).status, 404);
  });
});
