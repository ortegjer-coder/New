/**
 * Claude integration.
 *
 * The assistant returns JSON that maps 1:1 onto the editor's graph format, so
 * we use structured outputs (`output_config.format`) rather than parsing prose
 * or hand-rolling a tool schema. Requests are streamed and collapsed with
 * `finalMessage()`: adaptive thinking makes turns long enough that a
 * non-streaming call can bump into HTTP timeouts.
 */

const DEFAULT_MODEL = 'claude-opus-5';
const DEFAULT_EFFORT = 'medium';
const MAX_TOKENS = 16000;

const NODE_TYPES = ['start', 'task', 'decision', 'io', 'ai', 'subprocess', 'wait', 'end'];

const WORKFLOW_SCHEMA = {
  type: 'object',
  properties: {
    name: { type: 'string', description: 'Short title for the workflow.' },
    summary: {
      type: 'string',
      description: 'Two or three sentences for the user: what you built or changed, and any assumption you had to make.',
    },
    nodes: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Stable short id. Reuse existing ids when editing.' },
          type: { type: 'string', enum: NODE_TYPES },
          text: { type: 'string', description: 'Label shown in the box. Imperative and specific.' },
          notes: { type: 'string', description: 'Optional detail: owner, system, SLA. Empty string if none.' },
        },
        required: ['id', 'type', 'text', 'notes'],
        additionalProperties: false,
      },
    },
    edges: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          from: { type: 'string' },
          to: { type: 'string' },
          label: { type: 'string', description: 'Branch condition, e.g. "yes", "over $500". Empty string for plain flow.' },
        },
        required: ['from', 'to', 'label'],
        additionalProperties: false,
      },
    },
  },
  required: ['name', 'summary', 'nodes', 'edges'],
  additionalProperties: false,
};

const REVIEW_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string', description: 'One paragraph verdict on the workflow.' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          severity: { type: 'string', enum: ['blocker', 'concern', 'idea'] },
          title: { type: 'string' },
          detail: { type: 'string' },
          nodeIds: {
            type: 'array',
            items: { type: 'string' },
            description: 'Ids of the steps this is about. Empty array if it is about the workflow as a whole.',
          },
        },
        required: ['severity', 'title', 'detail', 'nodeIds'],
        additionalProperties: false,
      },
    },
  },
  required: ['summary', 'findings'],
  additionalProperties: false,
};

const SYSTEM = `You design process flowcharts. You produce workflow graphs that a human will read, edit and hand to their team.

The graph vocabulary:
- start / end   entry and exit points. Exactly one start; one or more ends.
- task          an action someone or something performs.
- decision      a branch. Must have at least two outgoing edges, each with a label.
- io            data crossing a boundary: a form, an email, a file, an API response.
- ai            a model call.
- subprocess    a workflow defined elsewhere, referenced here.
- wait          a pause for a human, a timer, or an external event.

Rules:
- Every node except start needs an incoming edge; every node except end needs an outgoing edge.
- Label decision branches ("yes", "no", "over $500", "on timeout").
- Prefer 6-14 steps. Collapse detail into a subprocess rather than sprawling.
- Labels are imperative and concrete: "Charge the saved card", not "Payment handling".
- Model the unhappy paths the user implies (rejection, timeout, failure) instead of a single straight line.
- Do not invent approval chains, systems, or roles the user did not mention. If a detail is genuinely
  needed and missing, pick the ordinary default and say so in the summary.

When editing an existing workflow: keep the ids of steps that survive, so the user's layout is preserved.
Only reshape the parts the request touches. Return the complete graph, not a patch.`;

let clientPromise = null;

async function getClient() {
  if (!clientPromise) {
    clientPromise = (async () => {
      const { default: Anthropic } = await import('@anthropic-ai/sdk');
      return new Anthropic();
    })();
  }
  return clientPromise;
}

export function isConfigured() {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

export function modelName() {
  return process.env.ANTHROPIC_MODEL || DEFAULT_MODEL;
}

function firstJson(message) {
  const block = message.content.find((b) => b.type === 'text');
  if (!block) throw new Error('The model returned no text content.');
  return JSON.parse(block.text);
}

async function ask({ schema, userContent }) {
  const client = await getClient();

  const message = await client.messages
    .stream({
      model: modelName(),
      max_tokens: MAX_TOKENS,
      system: SYSTEM,
      thinking: { type: 'adaptive' },
      output_config: {
        effort: process.env.ANTHROPIC_EFFORT || DEFAULT_EFFORT,
        format: { type: 'json_schema', schema },
      },
      messages: [{ role: 'user', content: userContent }],
    })
    .finalMessage();

  // Safety classifiers answer with a 200 and an empty/partial body — check
  // before touching content.
  if (message.stop_reason === 'refusal') {
    const category = message.stop_details?.category;
    const error = new Error(
      `Claude declined this request${category ? ` (${category})` : ''}. Rephrase it, or edit the workflow by hand.`,
    );
    error.code = 'refusal';
    throw error;
  }
  if (message.stop_reason === 'max_tokens') {
    throw new Error('The workflow came back truncated. Try a narrower request.');
  }

  return firstJson(message);
}

export async function generate(prompt) {
  const data = await ask({
    schema: WORKFLOW_SCHEMA,
    userContent: `Design a workflow for the following process.\n\n${prompt}`,
  });
  return { ...data, source: 'claude' };
}

export async function extend(prompt, graph) {
  const data = await ask({
    schema: WORKFLOW_SCHEMA,
    userContent: [
      'Here is the current workflow as JSON:',
      '```json',
      JSON.stringify(graph, null, 2),
      '```',
      '',
      'Apply this change and return the complete updated workflow:',
      prompt,
    ].join('\n'),
  });
  return { ...data, source: 'claude' };
}

export async function review(prompt, graph) {
  const data = await ask({
    schema: REVIEW_SCHEMA,
    userContent: [
      'Review this workflow. Look for missing branches, unhandled failures, steps that hide',
      'real complexity, ambiguous ownership, and anything a reader would trip over.',
      'Be specific and reference step ids. Do not pad the list — three sharp findings beat ten weak ones.',
      '',
      '```json',
      JSON.stringify(graph, null, 2),
      '```',
      ...(prompt ? ['', `The user also asked: ${prompt}`] : []),
    ].join('\n'),
  });
  return { ...data, source: 'claude' };
}
