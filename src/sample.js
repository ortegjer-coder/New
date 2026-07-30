/** A worked example so a first-time visitor sees a real workflow, not a void. */

import { emptyGraph, makeEdge, makeNode } from './graph.js';
import { layout } from './layout.js';

export function sampleWorkflow() {
  const graph = emptyGraph('Refund request');

  const def = (id, type, text, notes = '') => {
    const node = makeNode(type, { id, text, notes });
    graph.nodes.push(node);
    return node;
  };
  const link = (from, to, label = '') => graph.edges.push(makeEdge(from, to, { label }));

  def('start', 'start', 'Refund requested');
  def('intake', 'io', 'Collect order ID and reason');
  def('classify', 'ai', 'Classify reason and urgency', 'Model call — returns category + confidence.');
  def('eligible', 'decision', 'Within refund window?');
  def('amount', 'decision', 'Over $500?');
  def('approve', 'wait', 'Finance approval', 'SLA: one business day.');
  def('issue', 'task', 'Issue refund to original payment method');
  def('decline', 'task', 'Send decline with policy explanation');
  def('notify', 'io', 'Email the customer');
  def('done', 'end', 'Closed');

  link('start', 'intake');
  link('intake', 'classify');
  link('classify', 'eligible');
  link('eligible', 'amount', 'yes');
  link('eligible', 'decline', 'no');
  link('amount', 'approve', 'yes');
  link('amount', 'issue', 'no');
  link('approve', 'issue', 'approved');
  link('approve', 'decline', 'rejected');
  link('issue', 'notify');
  link('decline', 'notify');
  link('notify', 'done');

  return layout(graph, { direction: 'TB' });
}
