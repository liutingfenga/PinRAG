import type {
  DocumentItem,
  KnowledgeBase,
  SystemStatusV2,
  UserProfile,
  WorkspaceSummary,
} from '../types/workbench';

export interface DemoMetrics {
  documents: {
    documentCount: number;
    versionCount: number;
    activeVersionCount: number;
    activeChunkCount: number;
  };
  jobs: { pendingJobs: number; succeededJobs: number; failedJobs: number };
  questions: {
    totalRequests: number;
    greenCount: number;
    yellowCount: number;
    redCount: number;
    errorCount: number;
    p50LatencyMs: number;
    p95LatencyMs: number;
  };
  feedback: { openFeedback: number; upVotes: number; downVotes: number };
}

export interface DemoActivity {
  id: string;
  question: string;
  answer: string;
  status: 'green' | 'yellow' | 'red';
  time: string;
  source: string;
}

export const demoWorkspace: WorkspaceSummary = {
  id: 'ecommerce-demo',
  slug: 'ecommerce-demo',
  name: '电商客服知识中心',
  description: '电商售前、物流与售后服务知识工作台',
  role: 'owner',
  aclRevision: 12,
};

export const demoUser: UserProfile = {
  id: 'demo-owner',
  email: 'demo@pinrag.local',
  displayName: '演示管理员',
};

export const demoSystemStatus: SystemStatusV2 = {
  status: 'ok',
  embedding: {
    mode: 'local_hash',
    shortLabel: '本地向量',
    label: '本地哈希向量 · 256 维',
    detail: '演示模式使用本地哈希向量，无需外部 API 密钥。',
    isRemote: false,
    profile: 'hash',
    dimensions: 256,
    provider: null,
    model: null,
    configured: true,
    indexStrategy: {
      dims: 256,
      strategy: 'exact',
      approximateIndexAllowed: false,
      noApproxIndexReason: '演示数据使用本地哈希向量',
    },
  },
  rerank: { configured: false, adapterId: 'none', adapterVersion: 'demo' },
  generation: { configured: false },
  cookieSecurityMode: 'lan_http_insecure_opt_in',
  masterKeyConfigured: false,
  dbPool: { totalCount: 4, idleCount: 3, waitingCount: 0, configuredMax: 20, listenerConnected: true },
  parserService: { configured: false, reachable: false },
  sandboxService: { configured: false, reachable: false },
};

export const demoMetrics: DemoMetrics = {
  documents: { documentCount: 12, versionCount: 18, activeVersionCount: 12, activeChunkCount: 486 },
  jobs: { pendingJobs: 2, succeededJobs: 128, failedJobs: 3 },
  questions: {
    totalRequests: 1248,
    greenCount: 1086,
    yellowCount: 117,
    redCount: 45,
    errorCount: 0,
    p50LatencyMs: 420,
    p95LatencyMs: 980,
  },
  feedback: { openFeedback: 8, upVotes: 108, downVotes: 6 },
};

export const demoKnowledgeBases: KnowledgeBase[] = [
  {
    id: 'demo-kb-commerce-support',
    workspaceId: demoWorkspace.id,
    name: '电商客服 · 运营知识库',
    description: '覆盖售前咨询、订单物流、退款售后与会员服务的统一口径。',
    icon: 'shopping-bag',
    restricted: false,
    autoPublish: true,
    graphEnabled: true,
    activeIndexRevisionId: 'demo-index-r12',
    annotationRevision: 4,
    metadataRevision: 7,
    graphRevision: 3,
    aclRevision: 12,
    documentCount: 8,
    activeVersionCount: 8,
    updatedAt: '2026-12-25T10:12:00.000Z',
  },
  {
    id: 'demo-kb-after-sales',
    workspaceId: demoWorkspace.id,
    name: '售后与物流政策',
    description: '退换货时限、物流异常与赔付政策，供售后团队核对。',
    icon: 'cube',
    restricted: true,
    autoPublish: true,
    graphEnabled: false,
    activeIndexRevisionId: 'demo-index-r08',
    annotationRevision: 2,
    metadataRevision: 3,
    graphRevision: 0,
    aclRevision: 8,
    documentCount: 4,
    activeVersionCount: 4,
    updatedAt: '2026-12-24T16:40:00.000Z',
  },
];

const demoDocumentNames = [
  ['客服接待规范.md', 'md', 58],
  ['发货时效说明.md', 'md', 42],
  ['物流异常处理手册.docx', 'docx', 71],
  ['退款与退货政策.pdf', 'pdf', 86],
  ['换新服务流程.md', 'md', 53],
  ['会员权益说明.xlsx', 'xlsx', 64],
  ['优惠券使用规则.md', 'md', 37],
  ['大促客服应急预案.docx', 'docx', 74],
] as const;

export const demoDocuments: DocumentItem[] = demoDocumentNames.map(
  ([displayName, format, chunkCount], index) => ({
    id: `demo-document-${index + 1}`,
    knowledgeBaseId: demoKnowledgeBases[0].id,
    displayName,
    originalFilename: displayName,
    enabled: true,
    metadata: { department: '电商客服', category: index < 2 ? '售前' : index < 5 ? '售后' : '会员服务' },
    revision: index + 1,
    activeVersionId: `demo-version-${index + 1}`,
    format,
    activeStatus: 'active',
    graphBuildStatus: index < 5 ? 'completed' : 'queued',
    versionCount: index % 3 === 0 ? 2 : 1,
    chunkCount,
    latestVersionStatus: 'active',
    createdAt: `2026-12-${String(18 - Math.min(index, 9)).padStart(2, '0')}T08:00:00.000Z`,
    updatedAt: `2026-12-${String(25 - Math.min(index, 6)).padStart(2, '0')}T10:12:00.000Z`,
  }),
);

export const demoActivity: DemoActivity[] = [
  {
    id: 'demo-activity-1',
    question: '订单已付款，通常多久可以发货？',
    answer: '现货订单会在 24 小时内完成出库，预售商品以详情页承诺时间为准。',
    status: 'green',
    time: '刚刚',
    source: '发货时效说明.md · 第 12 行',
  },
  {
    id: 'demo-activity-2',
    question: '物流停滞几天可以申请补发？',
    answer: '找到 2 条相关政策，建议先核对承运商与订单类型。',
    status: 'yellow',
    time: '8 分钟前',
    source: '物流异常处理手册.docx · 第 4 段',
  },
  {
    id: 'demo-activity-3',
    question: '会员积分可以兑换现金吗？',
    answer: '当前知识库没有足够证据支持该结论，已跳过生成模型。',
    status: 'red',
    time: '21 分钟前',
    source: '未返回引用',
  },
];

export function isDemoMode() {
  if (import.meta.env.MODE === 'demo' || import.meta.env.VITE_DEMO_MODE === 'true') return true;
  if (typeof window === 'undefined') return false;
  return import.meta.env.DEV && new URLSearchParams(window.location.search).get('demo') === '1';
}
