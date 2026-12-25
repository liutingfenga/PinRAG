export type DocumentStatus =
  | 'queued'
  | 'processing'
  | 'ready'
  | 'active'
  | 'archived'
  | 'failed'
  | 'cancelled';

export type WorkspaceRole = 'owner' | 'admin' | 'editor' | 'viewer';

export interface WorkspaceSummary {
  id: string;
  slug: string;
  name: string;
  description: string;
  role: WorkspaceRole;
  aclRevision: number;
}

export interface UserProfile {
  id: string;
  email: string;
  displayName: string;
}

export interface AuthMeResponse {
  identityKind: string;
  user: UserProfile | null;
  csrfToken: string | null;
  workspaces: WorkspaceSummary[];
}

export interface KnowledgeBase {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  icon: string;
  restricted: boolean;
  autoPublish: boolean;
  graphEnabled: boolean;
  activeIndexRevisionId?: string | null;
  annotationRevision: number;
  metadataRevision: number;
  graphRevision: number;
  aclRevision: number;
  documentCount?: number;
  activeVersionCount?: number;
  updatedAt: string;
}

export interface DocumentItem {
  id: string;
  knowledgeBaseId: string;
  displayName: string;
  originalFilename: string | null;
  enabled: boolean;
  metadata: Record<string, unknown>;
  revision: number;
  activeVersionId: string | null;
  format: string | null;
  activeStatus: string | null;
  graphBuildStatus: string | null;
  versionCount: number;
  chunkCount: number;
  latestVersionStatus: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentRecord {
  id: string;
  key: string;
  digest: string;
  format: string;
  status: DocumentStatus;
  error: string | null;
  createdAt: string;
}

export interface ApiHealth {
  status: string;
  embedding: string;
  rerank: boolean;
  generation: boolean;
}

export interface SystemStatusV2 {
  status: string;
  embedding: {
    mode: string;
    shortLabel: string;
    label: string;
    detail: string;
    isRemote: boolean;
    profile: string;
    dimensions: number;
    provider: string | null;
    model: string | null;
    configured: boolean;
    indexStrategy: {
      dims: number;
      strategy: string;
      approximateIndexAllowed: boolean;
      noApproxIndexReason: string | null;
    };
  };
  rerank: { configured: boolean; adapterId: string; adapterVersion: string };
  generation: { configured: boolean };
  cookieSecurityMode: 'strict_https' | 'lan_http_insecure_opt_in';
  masterKeyConfigured: boolean;
  dbPool: {
    totalCount: number;
    idleCount: number;
    waitingCount: number;
    configuredMax: number | null;
    listenerConnected: boolean;
  };
  parserService: { configured: boolean; reachable: boolean; detail?: unknown };
  sandboxService: { configured: boolean; reachable: boolean };
}

export interface CitationItem {
  id: string;
  documentId?: string;
  displayName?: string;
  key?: string;
  versionId: string;
  text: string;
  location: Record<string, unknown>;
  evidenceOrigin?: string;
  reviewStatus?: string;
  ocrConfidence?: number | null;
  active?: boolean;
  verifiedAt?: string;
}

export interface QuestionAnswer {
  requestId: string;
  outputKind?: 'gated_qa' | 'general_generation';
  status: 'green' | 'yellow' | 'red';
  reason: 'NO_EVIDENCE' | 'PARTIAL' | 'AMBIGUOUS' | 'UNVERIFIED' | 'SUPPORTED';
  answer: string | null;
  resolvedQuery?: string;
  clarificationPrompt?: string | null;
  citations: CitationItem[];
  generationCalled: boolean;
  calls?: {
    queryRewriteCalled?: boolean;
    embeddingCalled?: boolean;
    rerankCalled?: boolean;
    generationCalled?: boolean;
    durationMs?: number;
  };
}

export interface ChatMessage {
  id: string;
  role: 'assistant' | 'user';
  content: string;
  resolvedQuery?: string;
  requestId?: string;
  outputKind?: 'gated_qa' | 'general_generation';
  status?: 'green' | 'yellow' | 'red';
  reason?: string;
  citations?: CitationItem[];
  result?: QuestionAnswer;
  createdAt?: string;
}
