/**
 * Client half of the assistant. All model access goes through the local
 * server so the API key never reaches the browser.
 */

import { normalize, toSpec } from './graph.js';

export const MODES = {
  generate: {
    label: 'Draft',
    hint: 'Describe a process and get a first-pass flowchart.',
    placeholder: 'Customer submits a refund request. Support triages it, finance approves anything over $500, then we issue the refund and email the customer.',
    replaces: true,
  },
  extend: {
    label: 'Edit',
    hint: 'Change the workflow on the canvas: add branches, split steps, handle failures.',
    placeholder: 'Add error handling around the payment step, and a retry loop that gives up after 3 attempts.',
    replaces: true,
  },
  review: {
    label: 'Review',
    hint: 'Critique the current workflow — gaps, missing branches, unclear steps.',
    placeholder: 'Focus on what happens when an external service is down.',
    replaces: false,
  },
};

export async function assist({ mode, prompt, graph, signal }) {
  const response = await fetch('/api/assist', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      mode,
      prompt,
      graph: mode === 'generate' ? null : toSpec(graph),
    }),
    signal,
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.ok === false) {
    throw new Error(payload.error || `Assistant failed (${response.status})`);
  }

  return {
    ...payload,
    graph: payload.graph ? normalize(payload.graph, { name: payload.graph.name }) : null,
  };
}

export async function assistantStatus() {
  try {
    const response = await fetch('/api/status');
    if (!response.ok) return { available: false };
    return await response.json();
  } catch {
    return { available: false, offline: true };
  }
}
