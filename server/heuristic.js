/**
 * Offline planner.
 *
 * Used when no ANTHROPIC_API_KEY is configured (and as the fallback if a
 * Claude call fails), so the editor is never dead in the water. It is a
 * deliberately simple text-to-steps parser — no model, no network.
 */

import { lint } from '../src/lint.js';

const SPLIT = /\n+|(?:\.\s+)|;|\s+\bthen\b\s+|\s*(?:->|→)\s*/i;

const RULES = [
  { type: 'decision', test: (s) => /\?$/.test(s) || /^(if|whether|check|verify|validate|does|is|are|has|should|can)\b/i.test(s) },
  { type: 'wait', test: (s) => /\b(wait|await|pause|approval|approve|sign[- ]?off|until|sla|review by)\b/i.test(s) },
  { type: 'ai', test: (s) => /\b(ai|model|llm|classify|summari[sz]e|generate|draft|extract|embed|score)\b/i.test(s) },
  { type: 'io', test: (s) => /\b(email|notify|send|collect|upload|download|import|export|input|form|report|write to|read from)\b/i.test(s) },
  { type: 'subprocess', test: (s) => /\b(sub-?process|sub-?workflow|pipeline|run the|invoke|call the)\b/i.test(s) },
];

function classify(text) {
  for (const rule of RULES) if (rule.test(text.trim())) return rule.type;
  return 'task';
}

function toSteps(prompt) {
  return String(prompt)
    .split(SPLIT)
    .map((s) => s.replace(/^\s*(?:\d+[.)]|[-*•])\s*/, '').replace(/\.$/, '').trim())
    .filter((s) => s.length > 2)
    .slice(0, 16);
}

function titleCaseFirst(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function buildChain(steps, { idPrefix = 's' } = {}) {
  const nodes = [];
  const edges = [];
  const id = (i) => `${idPrefix}${i}`;

  steps.forEach((text, i) => {
    nodes.push({ id: id(i), type: classify(text), text: titleCaseFirst(text), notes: '' });
  });

  let bailout = null;
  for (let i = 0; i < nodes.length; i += 1) {
    const next = nodes[i + 1];
    if (nodes[i].type === 'decision') {
      if (next) edges.push({ from: nodes[i].id, to: next.id, label: 'yes' });
      if (!bailout) {
        bailout = { id: `${idPrefix}_stop`, type: 'end', text: 'Stop — condition not met', notes: '' };
        nodes.push(bailout);
      }
      edges.push({ from: nodes[i].id, to: bailout.id, label: 'no' });
    } else if (next && next.type !== 'end') {
      edges.push({ from: nodes[i].id, to: next.id, label: '' });
    }
  }

  return { nodes, edges };
}

export function heuristicGenerate(prompt) {
  const steps = toSteps(prompt);
  if (!steps.length) {
    return {
      name: 'Untitled workflow',
      summary: 'I could not find any steps in that description. Try listing them one per line.',
      nodes: [],
      edges: [],
    };
  }

  const chain = buildChain(steps);
  const nodes = [
    { id: 'start', type: 'start', text: 'Start', notes: '' },
    ...chain.nodes,
    { id: 'finish', type: 'end', text: 'Done', notes: '' },
  ];
  const edges = [
    { from: 'start', to: chain.nodes[0].id, label: '' },
    ...chain.edges,
  ];

  // Anything with no outgoing edge (and that is not already an end) runs to Done.
  const hasOut = new Set(edges.map((e) => e.from));
  for (const node of chain.nodes) {
    if (!hasOut.has(node.id) && node.type !== 'end') {
      edges.push({ from: node.id, to: 'finish', label: '' });
    }
  }

  return {
    name: steps[0].slice(0, 48),
    summary: `Drafted ${chain.nodes.length} steps from your description. Decisions were given a "no" branch that stops the workflow — rewire those to match reality.`,
    nodes,
    edges,
  };
}

export function heuristicExtend(prompt, graph) {
  const base = {
    name: graph?.name || 'Workflow',
    nodes: [...(graph?.nodes || [])],
    edges: [...(graph?.edges || [])],
  };
  const steps = toSteps(prompt);
  if (!steps.length) {
    return { ...base, summary: 'Nothing recognisable to add. Try describing the new steps one per line.' };
  }

  const chain = buildChain(steps, { idPrefix: `x${Date.now().toString(36)}_` });
  const hasOut = new Set(base.edges.map((e) => e.from));
  const tail = base.nodes.filter((n) => n.type !== 'end' && !hasOut.has(n.id));
  const attachTo = tail[0] || base.nodes[base.nodes.length - 1];

  base.nodes.push(...chain.nodes);
  base.edges.push(...chain.edges);
  if (attachTo) base.edges.push({ from: attachTo.id, to: chain.nodes[0].id, label: '' });

  return {
    ...base,
    summary: `Appended ${chain.nodes.length} steps${attachTo ? ` after "${attachTo.text}"` : ''}. This is the offline planner, so placement is a guess — drag the connections where they belong.`,
  };
}

export function heuristicReview(graph) {
  const issues = lint({
    nodes: (graph?.nodes || []).map((n) => ({ ...n, x: 0, y: 0, w: 1, h: 1 })),
    edges: graph?.edges || [],
  });

  const findings = issues.map((issue) => ({
    severity: issue.level === 'error' ? 'blocker' : issue.level === 'warn' ? 'concern' : 'idea',
    title: issue.message,
    detail: 'Found by the local structural checks.',
    nodeIds: issue.nodes,
  }));

  if (!findings.length) {
    findings.push({
      severity: 'idea',
      title: 'Structure looks sound',
      detail: 'Every step is reachable and terminates. A model review would go further and question the content of the steps.',
      nodeIds: [],
    });
  }

  return {
    summary: 'Local review — structural checks only. Set ANTHROPIC_API_KEY for a substantive critique.',
    findings,
  };
}
