/**
 * Exercises server/claude.js against a stub that speaks the Messages API wire
 * format. This checks the request we build and the responses we accept without
 * spending tokens — the parts most likely to rot are the shape of
 * `output_config` and the refusal branch, and both are covered here.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const received = [];
let nextResponse = null;

function sse(events) {
  return events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
}

function textStream(text, { stopReason = 'end_turn', stopDetails = null } = {}) {
  return sse([
    {
      type: 'message_start',
      message: {
        id: 'msg_stub',
        type: 'message',
        role: 'assistant',
        model: 'claude-opus-5',
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 0 },
      },
    },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'message_delta',
      delta: { stop_reason: stopReason, stop_sequence: null, ...(stopDetails ? { stop_details: stopDetails } : {}) },
      usage: { output_tokens: 42 },
    },
    { type: 'message_stop' },
  ]);
}

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    received.push({ url: req.url, body: JSON.parse(Buffer.concat(chunks).toString() || '{}') });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(nextResponse);
  });
});

let claude;

test.before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  process.env.ANTHROPIC_API_KEY = 'sk-ant-test';
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.address().port}`;
  process.env.ANTHROPIC_MODEL = 'claude-opus-5';
  claude = await import('../server/claude.js');
});

test.after(() => new Promise((resolve) => server.close(resolve)));

test('generate sends a well-formed request and parses the graph back', async () => {
  received.length = 0;
  nextResponse = textStream(JSON.stringify({
    name: 'Onboarding',
    summary: 'Three steps.',
    nodes: [
      { id: 's', type: 'start', text: 'Start', notes: '' },
      { id: 't', type: 'task', text: 'Send welcome email', notes: '' },
      { id: 'e', type: 'end', text: 'Done', notes: '' },
    ],
    edges: [
      { from: 's', to: 't', label: '' },
      { from: 't', to: 'e', label: '' },
    ],
  }));

  const result = await claude.generate('New hire onboarding');

  assert.equal(result.source, 'claude');
  assert.equal(result.name, 'Onboarding');
  assert.equal(result.nodes.length, 3);

  const { url, body } = received[0];
  assert.equal(url, '/v1/messages');
  assert.equal(body.model, 'claude-opus-5');
  assert.equal(body.stream, true, 'streamed so long turns do not hit the HTTP timeout');
  assert.deepEqual(body.thinking, { type: 'adaptive' });
  assert.equal(body.output_config.format.type, 'json_schema');
  assert.equal(body.output_config.format.schema.additionalProperties, false);
  assert.ok(body.output_config.effort);
  assert.ok(!('temperature' in body), 'sampling params are rejected on this model family');
  assert.ok(!('budget_tokens' in (body.thinking || {})));
  assert.match(body.system, /decision/);
  assert.match(body.messages[0].content, /New hire onboarding/);
});

test('extend passes the current graph along', async () => {
  received.length = 0;
  nextResponse = textStream(JSON.stringify({
    name: 'Onboarding', summary: 'Added a check.', nodes: [], edges: [],
  }));

  await claude.extend('add a background check', { nodes: [{ id: 's', type: 'start', text: 'Start' }], edges: [] });
  assert.match(received[0].body.messages[0].content, /"id": "s"/);
  assert.match(received[0].body.messages[0].content, /add a background check/);
});

test('review asks for findings against the review schema', async () => {
  received.length = 0;
  nextResponse = textStream(JSON.stringify({
    summary: 'Mostly fine.',
    findings: [{ severity: 'concern', title: 'No timeout branch', detail: 'The wait step never expires.', nodeIds: ['w'] }],
  }));

  const result = await claude.review('', { nodes: [], edges: [] });
  assert.equal(result.findings[0].severity, 'concern');
  const props = received[0].body.output_config.format.schema.properties;
  assert.ok(props.findings, 'uses the review schema, not the workflow schema');
});

test('a refusal is surfaced as an error rather than an empty graph', async () => {
  nextResponse = textStream('', { stopReason: 'refusal', stopDetails: { type: 'refusal', category: 'cyber' } });
  await assert.rejects(
    () => claude.generate('something the classifier dislikes'),
    (error) => {
      assert.equal(error.code, 'refusal');
      assert.match(error.message, /declined/);
      return true;
    },
  );
});

test('a truncated response is reported instead of being parsed', async () => {
  nextResponse = textStream('{"name": "half a gra', { stopReason: 'max_tokens' });
  await assert.rejects(() => claude.generate('a very long process'), /truncated/);
});
