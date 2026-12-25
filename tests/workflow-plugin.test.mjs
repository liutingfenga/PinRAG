import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILTIN_WORKFLOW_TEMPLATES,
  executeWorkflow,
  validateWorkflowGraph,
} from '../packages/workflow-engine/dist/index.js';
import {
  buildBuiltInCatalog,
  runPluginContractTests,
  verifyPluginDigest,
  computeDigest,
} from '../packages/plugin-sdk/dist/index.js';

test('F15: Built-in workflow templates pass DAG & evidence gate validation', () => {
  assert.equal(BUILTIN_WORKFLOW_TEMPLATES.length, 3);
  for (const tpl of BUILTIN_WORKFLOW_TEMPLATES) {
    const check = validateWorkflowGraph(tpl.graph);
    assert.equal(check.valid, true, `${tpl.id}: ${check.errors.join(', ')}`);
  }
});

test('F15: Workflow validator rejects gate bypass and cycles', () => {
  const bypass = validateWorkflowGraph({
    nodes: [
      { id: 's', type: 'start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
      { id: 'l', type: 'llm', label: 'LLM', position: { x: 100, y: 0 }, config: {} },
      { id: 'o', type: 'qa_output', label: 'QA Out', position: { x: 200, y: 0 }, config: {} },
    ],
    edges: [
      { id: 'e1', source: 's', target: 'l', condition: 'always' },
      { id: 'e2', source: 'l', target: 'o', condition: 'always' },
    ],
  });
  assert.equal(bypass.valid, false);
  assert.ok(bypass.errors.some((e) => e.includes('GATE_BYPASS_FORBIDDEN') || e.includes('QA_OUTPUT_REQUIRES_EVIDENCE_GATE')));

  const cyclic = validateWorkflowGraph({
    nodes: [
      { id: 's', type: 'start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
      { id: 'a', type: 'variable', label: 'A', position: { x: 100, y: 0 }, config: { name: 'x' } },
      { id: 'b', type: 'variable', label: 'B', position: { x: 200, y: 0 }, config: { name: 'y' } },
    ],
    edges: [
      { id: 'e1', source: 's', target: 'a', condition: 'always' },
      { id: 'e2', source: 'a', target: 'b', condition: 'always' },
      { id: 'e3', source: 'b', target: 'a', condition: 'always' },
    ],
  });
  assert.equal(cyclic.valid, false);
  assert.ok(cyclic.errors.includes('CYCLE_DETECTED'));
});

test('F15: External HTTP timeout enters uncertain state in dispatch_ledger and refuses blind retry', async () => {
  const graph = {
    nodes: [
      { id: 's', type: 'start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
      { id: 'h', type: 'http', label: 'Notify', position: { x: 100, y: 0 }, config: { url: 'https://example.invalid/hook' } },
      { id: 'g', type: 'general_output', label: 'Out', position: { x: 200, y: 0 }, config: {} },
    ],
    edges: [
      { id: 'e1', source: 's', target: 'h', condition: 'always' },
      { id: 'e2', source: 'h', target: 'g', condition: 'always' },
    ],
  };
  let calls = 0;
  const run1 = await executeWorkflow(graph, { payload: 'x' }, {
    callHttp: async () => {
      calls++;
      return { ok: false, uncertain: true, error: 'SOCKET_TIMEOUT' };
    },
  });
  assert.equal(run1.status, 'uncertain');
  assert.equal(run1.dispatchLedger[0].status, 'uncertain');

  // Retrying with the same runId & uncertain ledger MUST NOT call external HTTP again!
  const run2 = await executeWorkflow(
    graph,
    { payload: 'x' },
    { callHttp: async () => { calls++; return { ok: true }; } },
    { runId: run1.runId, existingDispatchLedger: run1.dispatchLedger },
  );
  assert.equal(run2.status, 'uncertain');
  assert.equal(calls, 1);
});

test('F16: Built-in plugin catalog passes contract tests and digest verification', async () => {
  const catalog = buildBuiltInCatalog();
  assert.ok(catalog.length >= 4);
  for (const manifest of catalog) {
    const check = await runPluginContractTests(manifest);
    assert.equal(check.passed, true, `${manifest.id}: ${JSON.stringify(check.checks)}`);
  }
  const digest = computeDigest('plugin-payload');
  assert.equal(verifyPluginDigest('plugin-payload', digest), true);
  assert.equal(verifyPluginDigest('tampered-payload', digest), false);
});
