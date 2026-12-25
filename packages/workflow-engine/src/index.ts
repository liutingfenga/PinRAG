import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import type { AnswerV2, DispatchStatus } from '@pinrag/shared';

export const workflowNodeType = z.enum([
  'start',
  'variable',
  'query_rewrite',
  'retrieve',
  'rerank',
  'branch',
  'iterate',
  'llm',
  'http',
  'plugin',
  'evidence_gate',
  'qa_output',
  'general_output',
]);
export type WorkflowNodeType = z.infer<typeof workflowNodeType>;

export const valueType = z.enum(['any', 'text', 'list', 'boolean', 'candidates', 'gated_answer', 'json']);
export type ValueType = z.infer<typeof valueType>;

export interface NodeContract {
  type: WorkflowNodeType;
  label: string;
  inputType: ValueType;
  outputType: ValueType;
  requiredConfig: string[];
  hasSideEffects: boolean;
}

export const NODE_CONTRACTS: Record<WorkflowNodeType, NodeContract> = {
  start: { type: 'start', label: '开始与输入', inputType: 'any', outputType: 'any', requiredConfig: [], hasSideEffects: false },
  variable: { type: 'variable', label: '变量赋值', inputType: 'any', outputType: 'json', requiredConfig: ['name'], hasSideEffects: false },
  query_rewrite: { type: 'query_rewrite', label: '问题解析', inputType: 'text', outputType: 'text', requiredConfig: [], hasSideEffects: false },
  retrieve: { type: 'retrieve', label: '知识检索', inputType: 'text', outputType: 'candidates', requiredConfig: [], hasSideEffects: false },
  rerank: { type: 'rerank', label: '重排', inputType: 'candidates', outputType: 'candidates', requiredConfig: [], hasSideEffects: false },
  branch: { type: 'branch', label: '条件分支', inputType: 'any', outputType: 'any', requiredConfig: ['expression'], hasSideEffects: false },
  iterate: { type: 'iterate', label: '有界迭代', inputType: 'list', outputType: 'list', requiredConfig: ['maxIterations'], hasSideEffects: false },
  llm: { type: 'llm', label: '模型调用', inputType: 'any', outputType: 'text', requiredConfig: [], hasSideEffects: false },
  http: { type: 'http', label: 'HTTP 请求', inputType: 'any', outputType: 'json', requiredConfig: ['url'], hasSideEffects: true },
  plugin: { type: 'plugin', label: '插件调用', inputType: 'any', outputType: 'json', requiredConfig: ['pluginInstallId'], hasSideEffects: true },
  evidence_gate: { type: 'evidence_gate', label: '证据门控', inputType: 'candidates', outputType: 'gated_answer', requiredConfig: [], hasSideEffects: false },
  qa_output: { type: 'qa_output', label: '知识问答输出（受门控）', inputType: 'gated_answer', outputType: 'gated_answer', requiredConfig: [], hasSideEffects: false },
  general_output: { type: 'general_output', label: '通用文本输出（未核验）', inputType: 'any', outputType: 'text', requiredConfig: [], hasSideEffects: false },
};

export const workflowNodeSchema = z.object({
  id: z.string().min(1).max(64),
  type: workflowNodeType,
  label: z.string().min(1).max(120),
  position: z.object({ x: z.number(), y: z.number() }).default({ x: 0, y: 0 }),
  config: z.record(z.string(), z.unknown()).default({}),
});
export type WorkflowNode = z.infer<typeof workflowNodeSchema>;

export const workflowEdgeSchema = z.object({
  id: z.string().min(1).max(64),
  source: z.string().min(1),
  target: z.string().min(1),
  sourceHandle: z.string().optional(),
  condition: z.enum(['always', 'true', 'false']).default('always'),
});
export type WorkflowEdge = z.infer<typeof workflowEdgeSchema>;

export const workflowGraphSchema = z.object({
  nodes: z.array(workflowNodeSchema).min(1).max(100),
  edges: z.array(workflowEdgeSchema).max(200),
});
export type WorkflowGraph = z.infer<typeof workflowGraphSchema>;

export interface ValidationResult {
  valid: boolean;
  errors: string[];
  topologicalOrder: string[];
}

function isCompatible(outType: ValueType, inType: ValueType): boolean {
  if (inType === 'any') return true;
  if (inType === 'gated_answer') return outType === 'gated_answer'; // STRICT: cannot bypass evidence_gate!
  if (outType === 'any') return true;
  return outType === inType;
}

/**
 * Validates DAG acyclicity, node contracts, required config fields,
 * bounded iteration limits, and strict evidence_gate enforcement for qa_output.
 */
export function validateWorkflowGraph(graph: WorkflowGraph): ValidationResult {
  const errors: string[] = [];
  const nodeMap = new Map<string, WorkflowNode>();

  for (const node of graph.nodes) {
    if (nodeMap.has(node.id)) errors.push(`DUPLICATE_NODE_ID:${node.id}`);
    nodeMap.set(node.id, node);
    const contract = NODE_CONTRACTS[node.type];
    for (const key of contract.requiredConfig) {
      const val = node.config[key];
      if (val === undefined || val === null || val === '') {
        errors.push(`MISSING_CONFIG:${node.id}.${key}`);
      }
    }
    if (node.type === 'iterate') {
      const maxIter = Number(node.config.maxIterations ?? 0);
      if (!Number.isInteger(maxIter) || maxIter < 1 || maxIter > 50) {
        errors.push(`INVALID_MAX_ITERATIONS:${node.id}`);
      }
    }
  }

  const starts = graph.nodes.filter((n) => n.type === 'start');
  if (starts.length !== 1) errors.push('MUST_HAVE_EXACTLY_ONE_START_NODE');

  const adj = new Map<string, string[]>();
  const inDegree = new Map<string, number>();
  for (const n of graph.nodes) {
    adj.set(n.id, []);
    inDegree.set(n.id, 0);
  }

  for (const edge of graph.edges) {
    const src = nodeMap.get(edge.source);
    const dst = nodeMap.get(edge.target);
    if (!src || !dst) {
      errors.push(`INVALID_EDGE_ENDPOINT:${edge.id}`);
      continue;
    }
    const srcOut = NODE_CONTRACTS[src.type].outputType;
    const dstIn = NODE_CONTRACTS[dst.type].inputType;
    if (!isCompatible(srcOut, dstIn)) {
      if (dst.type === 'qa_output') {
        errors.push(`GATE_BYPASS_FORBIDDEN:${edge.source}->${edge.target}`);
      } else {
        errors.push(`INCOMPATIBLE_EDGE_TYPE:${edge.source}(${srcOut})->${edge.target}(${dstIn})`);
      }
    }
    adj.get(edge.source)!.push(edge.target);
    inDegree.set(edge.target, (inDegree.get(edge.target) ?? 0) + 1);
  }

  // Ensure every qa_output node actually has an incoming edge from evidence_gate
  for (const node of graph.nodes) {
    if (node.type === 'qa_output') {
      const incoming = graph.edges.filter((e) => e.target === node.id);
      if (!incoming.length || incoming.some((e) => nodeMap.get(e.source)?.type !== 'evidence_gate')) {
        errors.push(`QA_OUTPUT_REQUIRES_EVIDENCE_GATE:${node.id}`);
      }
    }
  }

  // Kahn's algorithm for cycle detection + topological order
  const queue: string[] = [];
  for (const [id, deg] of inDegree) if (deg === 0) queue.push(id);
  const order: string[] = [];
  while (queue.length) {
    const id = queue.shift()!;
    order.push(id);
    for (const next of adj.get(id) ?? []) {
      const d = (inDegree.get(next) ?? 1) - 1;
      inDegree.set(next, d);
      if (d === 0) queue.push(next);
    }
  }
  if (order.length !== graph.nodes.length) {
    errors.push('CYCLE_DETECTED');
  }

  return { valid: errors.length === 0, errors: [...new Set(errors)], topologicalOrder: order };
}

export interface DispatchEntry {
  dispatchId: string;
  nodeId: string;
  idempotencyKey: string;
  status: DispatchStatus;
  error?: string;
  resultSummary?: unknown;
  updatedAt: string;
}

export interface NodeRunRecord {
  nodeId: string;
  type: WorkflowNodeType;
  status: 'succeeded' | 'failed' | 'skipped' | 'uncertain' | 'cancelled';
  input: unknown;
  output: unknown;
  durationMs: number;
  error?: string;
  dispatchId?: string;
}

export interface WorkflowBudget {
  maxSteps?: number;
  maxIterations?: number;
  timeoutMs?: number;
}

export interface WorkflowRuntimeDeps {
  retrieve?: (query: string, config: Record<string, unknown>) => Promise<unknown[]>;
  rerank?: (query: string, candidates: unknown[], config: Record<string, unknown>) => Promise<unknown[]>;
  evidenceGate?: (query: string, candidates: unknown[], config: Record<string, unknown>) => Promise<AnswerV2>;
  rewriteQuery?: (query: string, config: Record<string, unknown>) => Promise<string>;
  callLlm?: (input: unknown, config: Record<string, unknown>) => Promise<string>;
  callHttp?: (
    input: unknown,
    config: Record<string, unknown>,
    idempotencyKey: string,
  ) => Promise<{ ok: boolean; uncertain?: boolean; data?: unknown; error?: string }>;
  callPlugin?: (
    input: unknown,
    config: Record<string, unknown>,
    idempotencyKey: string,
  ) => Promise<{ ok: boolean; uncertain?: boolean; data?: unknown; error?: string }>;
  onCheckpoint?: (nodeId: string, state: Record<string, unknown>) => Promise<void> | void;
  onDispatch?: (entry: DispatchEntry) => Promise<void> | void;
}

export interface WorkflowExecutionResult {
  runId: string;
  status: 'succeeded' | 'failed' | 'cancelled' | 'uncertain';
  outputKind: 'gated_qa' | 'general_generation';
  output: unknown;
  nodeRuns: NodeRunRecord[];
  dispatchLedger: DispatchEntry[];
  error?: string;
}

function redactSecrets(val: unknown): unknown {
  if (typeof val === 'string') return val;
  if (Array.isArray(val)) return val.map(redactSecrets);
  if (val && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = /key|token|secret|password|authorization/i.test(k) ? '[REDACTED]' : redactSecrets(v);
    }
    return out;
  }
  return val;
}

export async function executeWorkflow(
  graph: WorkflowGraph,
  initialInput: Record<string, unknown>,
  deps: WorkflowRuntimeDeps,
  options: {
    runId?: string;
    budget?: WorkflowBudget;
    signal?: AbortSignal;
    resumeState?: Record<string, unknown>;
    existingDispatchLedger?: DispatchEntry[];
  } = {},
): Promise<WorkflowExecutionResult> {
  const validation = validateWorkflowGraph(graph);
  const runId = options.runId ?? randomUUID();
  if (!validation.valid) {
    return {
      runId,
      status: 'failed',
      outputKind: 'general_generation',
      output: null,
      nodeRuns: [],
      dispatchLedger: [],
      error: validation.errors.join(', '),
    };
  }

  const maxSteps = options.budget?.maxSteps ?? 40;
  const maxIterations = options.budget?.maxIterations ?? 20;
  const timeoutMs = options.budget?.timeoutMs ?? 60_000;
  const deadline = Date.now() + timeoutMs;

  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
  const outputs = new Map<string, unknown>(Object.entries(options.resumeState ?? {}));
  const nodeRuns: NodeRunRecord[] = [];
  const dispatchLedger: DispatchEntry[] = [...(options.existingDispatchLedger ?? [])];
  let steps = 0;
  let finalOutputKind: 'gated_qa' | 'general_generation' = 'general_generation';
  let finalOutput: unknown = null;

  for (const nodeId of validation.topologicalOrder) {
    if (options.signal?.aborted) {
      return {
        runId,
        status: 'cancelled',
        outputKind: finalOutputKind,
        output: null,
        nodeRuns,
        dispatchLedger,
        error: 'TASK_CANCELLED',
      };
    }
    if (Date.now() > deadline) {
      return {
        runId,
        status: 'failed',
        outputKind: finalOutputKind,
        output: null,
        nodeRuns,
        dispatchLedger,
        error: 'TIMEOUT_EXCEEDED',
      };
    }
    if (++steps > maxSteps) {
      return {
        runId,
        status: 'failed',
        outputKind: finalOutputKind,
        output: null,
        nodeRuns,
        dispatchLedger,
        error: 'STEP_BUDGET_EXCEEDED',
      };
    }
    if (outputs.has(nodeId)) continue; // resumed checkpoint

    const node = nodeMap.get(nodeId)!;
    const incoming = graph.edges.filter((e) => e.target === nodeId);
    const prevValue = incoming.length ? outputs.get(incoming[0].source) : initialInput;
    const started = Date.now();

    try {
      let result: unknown = prevValue;
      let dispatchId: string | undefined;

      if (node.type === 'start') {
        result = initialInput;
      } else if (node.type === 'variable') {
        result = {
          ...(typeof initialInput === 'object' && initialInput ? initialInput : {}),
          [String(node.config.name)]: node.config.value ?? prevValue,
        };
      } else if (node.type === 'query_rewrite') {
        const q = typeof prevValue === 'string' ? prevValue : String((initialInput.question as string) ?? '');
        result = deps.rewriteQuery ? await deps.rewriteQuery(q, node.config) : q;
      } else if (node.type === 'retrieve') {
        const q = typeof prevValue === 'string' ? prevValue : String((initialInput.question as string) ?? '');
        result = deps.retrieve ? await deps.retrieve(q, node.config) : [];
      } else if (node.type === 'rerank') {
        const q = String((initialInput.question as string) ?? '');
        const cands = Array.isArray(prevValue) ? prevValue : [];
        result = deps.rerank ? await deps.rerank(q, cands, node.config) : cands;
      } else if (node.type === 'branch') {
        result = Boolean(prevValue);
      } else if (node.type === 'iterate') {
        const cap = Math.min(Number(node.config.maxIterations ?? maxIterations), maxIterations);
        const list = Array.isArray(prevValue) ? prevValue : [prevValue];
        if (list.length > cap) {
          throw Error(`ITERATION_LIMIT_EXCEEDED:${list.length}>${cap}`);
        }
        result = list;
      } else if (node.type === 'llm') {
        result = deps.callLlm ? await deps.callLlm(prevValue, node.config) : String(prevValue ?? '');
      } else if (node.type === 'http' || node.type === 'plugin') {
        const idempotencyKey = `${runId}:${node.id}`;
        const existing = dispatchLedger.find((d) => d.idempotencyKey === idempotencyKey);
        if (existing?.status === 'uncertain') {
          return {
            runId,
            status: 'uncertain',
            outputKind: finalOutputKind,
            output: null,
            nodeRuns,
            dispatchLedger,
            error: `SIDE_EFFECT_UNCERTAIN:${existing.dispatchId}`,
          };
        }
        if (existing?.status === 'succeeded') {
          result = existing.resultSummary;
          dispatchId = existing.dispatchId;
        } else {
          dispatchId = randomUUID();
          const pendingEntry: DispatchEntry = {
            dispatchId,
            nodeId: node.id,
            idempotencyKey,
            status: 'pending',
            updatedAt: new Date().toISOString(),
          };
          dispatchLedger.push(pendingEntry);
          await deps.onDispatch?.(pendingEntry);
          const resp =
            node.type === 'http'
              ? await deps.callHttp?.(prevValue, node.config, idempotencyKey)
              : await deps.callPlugin?.(prevValue, node.config, idempotencyKey);
          if (!resp) {
            pendingEntry.status = 'failed';
            pendingEntry.error = 'EXECUTOR_NOT_AVAILABLE';
            pendingEntry.updatedAt = new Date().toISOString();
            await deps.onDispatch?.(pendingEntry);
            throw Error('EXECUTOR_NOT_AVAILABLE');
          }
          if (resp.uncertain) {
            // Side effect timed out ambiguously -> enter uncertain state, refuse blind retry!
            pendingEntry.status = 'uncertain';
            pendingEntry.error = resp.error ?? 'AMBIGUOUS_TIMEOUT';
            pendingEntry.updatedAt = new Date().toISOString();
            await deps.onDispatch?.(pendingEntry);
            nodeRuns.push({
              nodeId,
              type: node.type,
              status: 'uncertain',
              input: redactSecrets(prevValue),
              output: null,
              durationMs: Date.now() - started,
              error: pendingEntry.error,
              dispatchId,
            });
            return {
              runId,
              status: 'uncertain',
              outputKind: finalOutputKind,
              output: null,
              nodeRuns,
              dispatchLedger,
              error: pendingEntry.error,
            };
          }
          if (!resp.ok) {
            pendingEntry.status = 'failed';
            pendingEntry.error = resp.error ?? 'DISPATCH_FAILED';
            pendingEntry.updatedAt = new Date().toISOString();
            await deps.onDispatch?.(pendingEntry);
            throw Error(pendingEntry.error);
          }
          pendingEntry.status = 'succeeded';
          pendingEntry.resultSummary = redactSecrets(resp.data);
          pendingEntry.updatedAt = new Date().toISOString();
          await deps.onDispatch?.(pendingEntry);
          result = resp.data;
        }
      } else if (node.type === 'evidence_gate') {
        const q = String((initialInput.question as string) ?? '');
        const cands = Array.isArray(prevValue) ? prevValue : [];
        if (!deps.evidenceGate) throw Error('EVIDENCE_GATE_DEPENDENCY_MISSING');
        result = await deps.evidenceGate(q, cands, node.config);
      } else if (node.type === 'qa_output') {
        finalOutputKind = 'gated_qa';
        finalOutput = prevValue;
        result = prevValue;
      } else if (node.type === 'general_output') {
        finalOutputKind = 'general_generation';
        finalOutput = { outputKind: 'general_generation', text: prevValue };
        result = finalOutput;
      }

      outputs.set(nodeId, result);
      nodeRuns.push({
        nodeId,
        type: node.type,
        status: 'succeeded',
        input: redactSecrets(prevValue),
        output: redactSecrets(result),
        durationMs: Date.now() - started,
        dispatchId,
      });
      await deps.onCheckpoint?.(nodeId, Object.fromEntries(outputs));
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'NODE_EXECUTION_ERROR';
      nodeRuns.push({
        nodeId,
        type: node.type,
        status: 'failed',
        input: redactSecrets(prevValue),
        output: null,
        durationMs: Date.now() - started,
        error: msg,
      });
      return {
        runId,
        status: 'failed',
        outputKind: finalOutputKind,
        output: null,
        nodeRuns,
        dispatchLedger,
        error: msg,
      };
    }
  }

  return {
    runId,
    status: 'succeeded',
    outputKind: finalOutputKind,
    output: finalOutput,
    nodeRuns,
    dispatchLedger,
  };
}

export interface WorkflowTemplate {
  id: string;
  name: string;
  description: string;
  category: 'qa' | 'compliance' | 'ingestion';
  graph: WorkflowGraph;
}

export const BUILTIN_WORKFLOW_TEMPLATES: WorkflowTemplate[] = [
  {
    id: 'customer-service-qa',
    name: '客服问答（受门控）',
    description: '问题解析 -> 知识检索 -> 重排 -> 证据门控 -> 受门控问答输出',
    category: 'qa',
    graph: {
      nodes: [
        { id: 'n1', type: 'start', label: '开始与问题输入', position: { x: 80, y: 120 }, config: {} },
        { id: 'n2', type: 'query_rewrite', label: '问题解析', position: { x: 280, y: 120 }, config: {} },
        { id: 'n3', type: 'retrieve', label: '混合检索', position: { x: 480, y: 120 }, config: { topK: 10 } },
        { id: 'n4', type: 'rerank', label: '重排', position: { x: 680, y: 120 }, config: {} },
        { id: 'n5', type: 'evidence_gate', label: '三态证据门控', position: { x: 880, y: 120 }, config: {} },
        { id: 'n6', type: 'qa_output', label: '受门控问答输出', position: { x: 1080, y: 120 }, config: {} },
      ],
      edges: [
        { id: 'e1', source: 'n1', target: 'n2', condition: 'always' },
        { id: 'e2', source: 'n2', target: 'n3', condition: 'always' },
        { id: 'e3', source: 'n3', target: 'n4', condition: 'always' },
        { id: 'e4', source: 'n4', target: 'n5', condition: 'always' },
        { id: 'e5', source: 'n5', target: 'n6', condition: 'always' },
      ],
    },
  },
  {
    id: 'contract-clause-check',
    name: '合同条款核验',
    description: '检索合同条款 -> 证据门控严格核验 -> 输出可溯源结论',
    category: 'compliance',
    graph: {
      nodes: [
        { id: 'n1', type: 'start', label: '合同核验问题', position: { x: 80, y: 120 }, config: {} },
        { id: 'n2', type: 'retrieve', label: '检索合同与附件', position: { x: 320, y: 120 }, config: { minCoverage: 0.42 } },
        { id: 'n3', type: 'evidence_gate', label: '严格条款门控', position: { x: 560, y: 120 }, config: { strongCoverage: 0.8 } },
        { id: 'n4', type: 'qa_output', label: '条款核验输出', position: { x: 800, y: 120 }, config: {} },
      ],
      edges: [
        { id: 'e1', source: 'n1', target: 'n2', condition: 'always' },
        { id: 'e2', source: 'n2', target: 'n3', condition: 'always' },
        { id: 'e3', source: 'n3', target: 'n4', condition: 'always' },
      ],
    },
  },
  {
    id: 'document-ingestion',
    name: '文档入库处理与通知',
    description: '解析文档切片列表 -> 有界迭代检查 -> 通用摘要输出（非问答核验）',
    category: 'ingestion',
    graph: {
      nodes: [
        { id: 'n1', type: 'start', label: '入库批次事件', position: { x: 80, y: 120 }, config: {} },
        { id: 'n2', type: 'variable', label: '标记来源标签', position: { x: 300, y: 120 }, config: { name: 'pipeline', value: 'ingest-v2' } },
        { id: 'n3', type: 'llm', label: '生成入库摘要', position: { x: 540, y: 120 }, config: { mode: 'summary' } },
        { id: 'n4', type: 'general_output', label: '通用处理输出（未核验）', position: { x: 780, y: 120 }, config: {} },
      ],
      edges: [
        { id: 'e1', source: 'n1', target: 'n2', condition: 'always' },
        { id: 'e2', source: 'n2', target: 'n3', condition: 'always' },
        { id: 'e3', source: 'n3', target: 'n4', condition: 'always' },
      ],
    },
  },
];
