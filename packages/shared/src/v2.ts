import { z } from 'zod';

// --- Upload and encoding limits (F01) ---
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
export const MAX_DISPLAY_NAME_CHARS = 200;
export const MAX_DISPLAY_NAME_BYTES = MAX_DISPLAY_NAME_CHARS * 4;
export const MULTIPART_MAX_FIELDS = 16;
export const MULTIPART_FIELD_SIZE_BYTES = 4096;
export const CORE_UPLOAD_FORMATS = ['xlsx', 'pdf', 'docx', 'md', 'txt'] as const;
export const MULTIMODAL_UPLOAD_FORMATS = [
  'xlsx',
  'pdf',
  'docx',
  'md',
  'txt',
  'png',
  'jpg',
  'jpeg',
] as const;

/**
 * Safely decode a multipart filename that Multer/busboy may have parsed as Latin-1
 * while the browser sent UTF-8 bytes.
 */
export function decodeMultipartFilename(raw: string): string {
  if (!raw) return 'unnamed';
  const normalized = raw.replace(/\0/g, '').trim();
  // If every code unit fits in 0..255 and contains bytes >= 0x80, attempt UTF-8 recovery
  if ([...normalized].every((ch) => ch.charCodeAt(0) <= 0xff) && /[\x80-\xff]/.test(normalized)) {
    const recovered = Buffer.from(normalized, 'latin1').toString('utf8');
    if (!recovered.includes('\ufffd')) return recovered.normalize('NFC');
  }
  return normalized.normalize('NFC');
}

export function sanitizeDisplayName(raw: string): string {
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .normalize('NFC');
  if (!cleaned) return '未命名文档';
  const chars = [...cleaned];
  return chars.length > MAX_DISPLAY_NAME_CHARS
    ? chars.slice(0, MAX_DISPLAY_NAME_CHARS).join('')
    : cleaned;
}

// --- Error contract (§8.1) ---
export const apiErrorCode = z.enum([
  'VALIDATION_ERROR',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'NOT_FOUND',
  'SOURCE_SUPERSEDED',
  'REVISION_CONFLICT',
  'PROFILE_MISMATCH',
  'PROVIDER_ERROR',
  'TASK_CANCELLED',
  'LIMIT_EXCEEDED',
  'CAPABILITY_UNAVAILABLE',
  'SSRF_BLOCKED',
  'INTERNAL_ERROR',
]);
export type ApiErrorCode = z.infer<typeof apiErrorCode>;

export const apiErrorPayload = z.object({
  requestId: z.string(),
  code: apiErrorCode,
  message: z.string(),
  retryable: z.boolean(),
  details: z.record(z.string(), z.unknown()).optional(),
});
export type ApiErrorPayload = z.infer<typeof apiErrorPayload>;

// --- Evidence origin, review status & output kinds (§3.1.2) ---
export const evidenceOrigin = z.enum([
  'native_text',
  'human_curated',
  'ocr_text',
  'vlm_description',
  'graph_relation',
  'synthesized_text',
]);
export type EvidenceOrigin = z.infer<typeof evidenceOrigin>;

export const reviewStatus = z.enum(['unreviewed', 'approved', 'rejected']);
export type ReviewStatus = z.infer<typeof reviewStatus>;

export const outputKind = z.enum(['gated_qa', 'general_generation']);
export type OutputKind = z.infer<typeof outputKind>;

export const gateStatus = z.enum(['green', 'yellow', 'red']);
export type GateStatus = z.infer<typeof gateStatus>;

export const gateReason = z.enum([
  'NO_EVIDENCE',
  'PARTIAL',
  'AMBIGUOUS',
  'UNVERIFIED',
  'SUPPORTED',
]);
export type GateReason = z.infer<typeof gateReason>;

export const bboxSchema = z.tuple([z.number(), z.number(), z.number(), z.number()]);
export const pageSizeSchema = z.object({ width: z.number().positive(), height: z.number().positive() });
export const tableCoordSchema = z.object({
  tableIndex: z.number().int().nonnegative(),
  row: z.number().int().positive(),
  col: z.number().int().positive().optional(),
  headerPath: z.array(z.string()).optional(),
});

export const locationV2 = z.object({
  schemaVersion: z.literal(2),
  kind: z.enum(['xlsx', 'pdf', 'docx', 'text', 'image', 'web', 'feishu_doc', 'feishu_sheet']),
  sheet: z.string().optional(),
  row: z.number().int().positive().optional(),
  col: z.number().int().positive().optional(),
  headerPath: z.array(z.string()).optional(),
  page: z.number().int().positive().optional(),
  pageSize: pageSizeSchema.optional(),
  coordSystem: z.enum(['top-left-pt', 'top-left-px', 'bottom-left-pt']).optional(),
  bbox: bboxSchema.optional(),
  blockId: z.string().optional(),
  paragraph: z.number().int().positive().optional(),
  table: tableCoordSchema.optional(),
  line: z.number().int().positive().optional(),
  url: z.string().optional(),
  engine: z.string().optional(),
  engineVersion: z.string().optional(),
  evidenceOrigin: evidenceOrigin.default('native_text'),
  reviewStatus: reviewStatus.default('approved'),
  ocrConfidence: z.number().min(0).max(1).nullable().optional(),
  cropAssetId: z.string().uuid().nullable().optional(),
  verifier: z.string().nullable().optional(),
});
export type LocationV2 = z.infer<typeof locationV2>;

// Union accepting both legacy v1 location and versioned v2 location
export const anyLocation = z.union([
  locationV2,
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('xlsx'), sheet: z.string(), row: z.number().int().positive() }),
    z.object({ kind: z.literal('pdf'), page: z.number().int().positive() }),
    z.object({ kind: z.literal('docx'), paragraph: z.number().int().positive() }),
    z.object({ kind: z.literal('text'), line: z.number().int().positive() }),
  ]),
]);
export type AnyLocation = z.infer<typeof anyLocation>;

// --- F02: Embedding display normalization (shared between API & Web) ---
export interface EmbeddingDisplayInfo {
  mode: 'local_hash' | 'remote' | 'unconfigured' | 'disconnected' | 'unknown';
  shortLabel: string;
  label: string;
  detail: string;
  isRemote: boolean;
}

export function resolveEmbeddingDisplay(
  input:
    | {
        status?: string;
        embedding?: string | null;
        mode?: string | null;
        provider?: string | null;
        model?: string | null;
        profile?: string | null;
        dimensions?: number | null;
        configured?: boolean;
      }
    | null
    | undefined,
): EmbeddingDisplayInfo {
  if (!input) {
    return {
      mode: 'disconnected',
      shortLabel: '—',
      label: '服务待连接',
      detail: '尚未连接到后端健康检查端点',
      isRemote: false,
    };
  }
  const rawMode = input.mode ?? input.embedding;
  if (rawMode === 'hash' || rawMode === 'hash-256-v1' || rawMode === 'local_hash') {
    return {
      mode: 'local_hash',
      shortLabel: 'Local',
      label: '本地 Hash 向量',
      detail: input.dimensions ? `本地 256 维确定性哈希 (${input.dimensions} 维)` : '本地 256 维确定性哈希（离线可用）',
      isRemote: false,
    };
  }
  if (rawMode === 'remote') {
    const provider = input.provider || '远程供应商';
    const model = input.model ? ` · ${input.model}` : '';
    const dims = input.dimensions ? ` (${input.dimensions} 维)` : '';
    return {
      mode: 'remote',
      shortLabel: 'Remote',
      label: `${provider}${model}`,
      detail: `远程向量服务${dims}`,
      isRemote: true,
    };
  }
  if (input.configured === false || rawMode === 'unconfigured' || rawMode === 'none') {
    return {
      mode: 'unconfigured',
      shortLabel: '未配置',
      label: '未配置向量服务',
      detail: '请在连接与设置中配置向量模型或启用本地 Hash 模式',
      isRemote: false,
    };
  }
  return {
    mode: 'unknown',
    shortLabel: '未知',
    label: `未知向量模式 (${String(rawMode ?? 'empty')})`,
    detail: '健康响应未匹配已知模式，已拒绝默认标记为 Cloud',
    isRemote: false,
  };
}

// --- Identity & RBAC (F10) ---
export const workspaceRole = z.enum(['owner', 'admin', 'editor', 'viewer']);
export type WorkspaceRole = z.infer<typeof workspaceRole>;

const ROLE_WEIGHT: Record<WorkspaceRole, number> = {
  viewer: 1,
  editor: 2,
  admin: 3,
  owner: 4,
};

export function hasRole(actual: WorkspaceRole, required: WorkspaceRole): boolean {
  return ROLE_WEIGHT[actual] >= ROLE_WEIGHT[required];
}

export const cookieSecurityMode = z.enum(['strict_https', 'lan_http_insecure_opt_in']);
export type CookieSecurityMode = z.infer<typeof cookieSecurityMode>;

// --- State machines (§7.2) ---
export const versionStatus = z.enum([
  'queued',
  'processing',
  'ready',
  'active',
  'archived',
  'failed',
  'cancelled',
]);
export type VersionStatus = z.infer<typeof versionStatus>;

export const jobStatus = z.enum([
  'queued',
  'running',
  'cancel_requested',
  'succeeded',
  'failed',
  'cancelled',
]);
export type JobStatus = z.infer<typeof jobStatus>;

export const indexRevisionStatus = z.enum([
  'building',
  'validating',
  'active',
  'superseded',
  'failed',
]);
export type IndexRevisionStatus = z.infer<typeof indexRevisionStatus>;

export const graphBuildStatus = z.enum([
  'not_enabled',
  'queued',
  'building',
  'ready',
  'failed',
  'stale',
]);
export type GraphBuildStatus = z.infer<typeof graphBuildStatus>;

export const evalRunStatus = z.enum([
  'queued',
  'running',
  'completed',
  'failed',
  'cancelled',
  'invalidated',
]);
export type EvalRunStatus = z.infer<typeof evalRunStatus>;

export const workflowRevisionStatus = z.enum(['draft', 'published', 'archived']);
export type WorkflowRevisionStatus = z.infer<typeof workflowRevisionStatus>;

export const pluginInstallStatus = z.enum([
  'installed',
  'enabled',
  'disabled',
  'upgrading',
  'failed',
  'removed',
]);
export type PluginInstallStatus = z.infer<typeof pluginInstallStatus>;

export const dispatchStatus = z.enum(['pending', 'succeeded', 'failed', 'uncertain']);
export type DispatchStatus = z.infer<typeof dispatchStatus>;

export const feedbackStatus = z.enum(['open', 'in_progress', 'resolved', 'dismissed']);
export type FeedbackStatus = z.infer<typeof feedbackStatus>;

// --- Chunking & upload v2 (F01/F04/F17) ---
export const chunkStrategy = z.enum(['structural', 'fixed', 'recursive']);
export type ChunkStrategy = z.infer<typeof chunkStrategy>;

export const uploadV2Options = z.object({
  knowledgeBaseId: z.string().uuid().optional(),
  documentId: z.string().uuid().optional(),
  displayName: z
    .string()
    .transform((v) => sanitizeDisplayName(v))
    .refine((v) => [...v].length >= 1 && [...v].length <= MAX_DISPLAY_NAME_CHARS, {
      message: `displayName must be 1..${MAX_DISPLAY_NAME_CHARS} Unicode characters`,
    })
    .optional(),
  headerRows: z.coerce.number().int().min(1).max(8).default(1),
  chunkStrategy: chunkStrategy.default('structural'),
  chunkSize: z.coerce.number().int().min(100).max(4000).default(800),
  chunkOverlap: z.coerce.number().int().min(0).max(1000).default(120),
  enableOcr: z.coerce.boolean().default(false),
  enableVision: z.coerce.boolean().default(false),
  autoPublish: z.coerce.boolean().default(true),
  idempotencyKey: z.string().max(128).optional(),
});
export type UploadV2Options = z.infer<typeof uploadV2Options>;

// --- Metadata fields & typed AND/OR filters (F10) ---
export const metadataFieldType = z.enum(['text', 'number', 'date', 'boolean', 'enum']);
export type MetadataFieldType = z.infer<typeof metadataFieldType>;

export const metadataOperator = z.enum([
  'eq',
  'neq',
  'contains',
  'gt',
  'gte',
  'lt',
  'lte',
  'in',
  'exists',
]);
export type MetadataOperator = z.infer<typeof metadataOperator>;

export interface MetadataFilterCondition {
  kind: 'condition';
  field: string;
  op: MetadataOperator;
  value: string | number | boolean | string[] | null;
}

export interface MetadataFilterGroup {
  kind: 'group';
  logic: 'AND' | 'OR';
  items: MetadataFilterNode[];
}

export type MetadataFilterNode = MetadataFilterCondition | MetadataFilterGroup;

export const metadataFilterConditionSchema: z.ZodType<MetadataFilterCondition> = z.object({
  kind: z.literal('condition'),
  field: z.string().regex(/^[a-zA-Z0-9_.-]{1,64}$/),
  op: metadataOperator,
  value: z.union([z.string(), z.number(), z.boolean(), z.array(z.string()), z.null()]),
});

export const metadataFilterNodeSchema: z.ZodType<MetadataFilterNode> = z.lazy(() =>
  z.union([
    metadataFilterConditionSchema,
    z.object({
      kind: z.literal('group'),
      logic: z.enum(['AND', 'OR']),
      items: z.array(metadataFilterNodeSchema).max(32),
    }),
  ]),
);

// --- Citations & Question Answer v2 ---
export const citationV2 = z.object({
  id: z.string().uuid(),
  documentId: z.string().uuid(),
  displayName: z.string(),
  key: z.string().optional(),
  versionId: z.string().uuid(),
  knowledgeBaseId: z.string().uuid().optional(),
  text: z.string(),
  location: anyLocation,
  evidenceOrigin: evidenceOrigin,
  reviewStatus: reviewStatus,
  engine: z.string().optional(),
  engineVersion: z.string().optional(),
  ocrConfidence: z.number().min(0).max(1).nullable().optional(),
  cropAssetId: z.string().uuid().nullable().optional(),
  verifier: z.string().nullable().optional(),
  active: z.boolean().default(true),
  verifiedAt: z.string().optional(),
});
export type CitationV2 = z.infer<typeof citationV2>;

export const callSummarySchema = z.object({
  queryRewriteCalled: z.boolean().default(false),
  embeddingCalled: z.boolean().default(false),
  rerankCalled: z.boolean().default(false),
  generationCalled: z.boolean().default(false),
  inputTokens: z.number().int().nonnegative().nullable().default(null),
  outputTokens: z.number().int().nonnegative().nullable().default(null),
  estimatedCostUsd: z.number().nonnegative().nullable().default(null),
  costIsEstimate: z.boolean().default(false),
  durationMs: z.number().nonnegative().default(0),
});
export type CallSummary = z.infer<typeof callSummarySchema>;

export const answerV2 = z.object({
  requestId: z.string().uuid(),
  outputKind: outputKind.default('gated_qa'),
  status: gateStatus,
  reason: gateReason,
  answer: z.string().nullable(),
  resolvedQuery: z.string().optional(),
  clarificationPrompt: z.string().nullable().optional(),
  citations: z.array(citationV2),
  generationCalled: z.boolean(),
  calls: callSummarySchema.optional(),
  snapshot: z
    .object({
      indexRevisionId: z.string().nullable().optional(),
      policyRevisionId: z.string().nullable().optional(),
      annotationRevision: z.number().int().nonnegative().optional(),
      metadataRevision: z.number().int().nonnegative().optional(),
      graphRevision: z.number().int().nonnegative().optional(),
      aclRevision: z.number().int().nonnegative().optional(),
      statsScope: z.string().optional(),
      corpusDocCount: z.number().int().nonnegative().optional(),
      ambiguityConflictCount: z.number().int().nonnegative().optional(),
    })
    .optional(),
});
export type AnswerV2 = z.infer<typeof answerV2>;

// --- Rerank adapters (F09) ---
export const rerankAdapterId = z.enum([
  'cohere_v1',
  'jina_v1',
  'tei_v1',
  'bge_raw_v1',
  'dashscope_v1',
]);
export type RerankAdapterId = z.infer<typeof rerankAdapterId>;

// --- Data source types (F12) ---
export const dataSourceType = z.enum([
  'web',
  'file_url',
  'server_dir',
  'feishu_doc',
  'feishu_sheet',
]);
export type DataSourceType = z.infer<typeof dataSourceType>;

// --- Retrieval mode (F05/F14) ---
export const retrievalMode = z.enum(['vector', 'keyword', 'hybrid', 'graph', 'hybrid_graph']);
export type RetrievalMode = z.infer<typeof retrievalMode>;

export const retrievalPolicySchema = z.object({
  mode: retrievalMode.default('hybrid'),
  topK: z.number().int().min(1).max(100).default(10),
  candidatePool: z.number().int().min(10).max(500).default(50),
  bm25Weight: z.number().min(0).max(1).default(0.6),
  vectorWeight: z.number().min(0).max(1).default(0.4),
  rerankEnabled: z.boolean().default(true),
  rerankWeight: z.number().min(0).max(1).default(0.6),
  minCoverage: z.number().min(0).max(1).default(0.42),
  strongCoverage: z.number().min(0).max(1).default(0.8),
  minScore: z.number().min(0).max(1).default(0.45),
});
export type RetrievalPolicy = z.infer<typeof retrievalPolicySchema>;

export const systemCapabilitiesSchema = z.object({
  maxUploadBytes: z.number().int().positive(),
  maxChunksPerDocument: z.number().int().positive(),
  maxPdfPages: z.number().int().positive(),
  maxDisplayNameChars: z.number().int().positive(),
  maxDisplayNameBytes: z.number().int().positive(),
  supportedFormats: z.array(z.string()),
  cookieSecurityMode: cookieSecurityMode,
  privateHttpAllowlistConfigured: z.boolean(),
  allowedServerDirsConfigured: z.boolean(),
  parserServiceConfigured: z.boolean(),
  sandboxServiceConfigured: z.boolean(),
  graphEnabled: z.boolean(),
  rerankAdapters: z.array(rerankAdapterId),
  workflowBudgets: z.object({
    maxSteps: z.number().int().positive(),
    maxIterations: z.number().int().positive(),
    maxTimeoutMs: z.number().int().positive(),
  }),
  indexStrategyNotes: z.string(),
});
export type SystemCapabilities = z.infer<typeof systemCapabilitiesSchema>;

// --- Model roles (F09) ---
export const modelRole = z.enum([
  'embedding',
  'rerank',
  'llm',
  'query_rewrite',
  'entity_extract',
  'vision',
]);
export type ModelRole = z.infer<typeof modelRole>;
