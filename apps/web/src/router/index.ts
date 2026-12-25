import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router';
import { useAuthStore } from '../stores/auth';

const routes: RouteRecordRaw[] = [
  {
    path: '/login',
    name: 'login',
    component: () => import('../features/auth/LoginView.vue'),
    meta: { public: true, title: '登录' },
  },
  {
    path: '/p/:token',
    name: 'published-app',
    component: () => import('../features/apps/PublishedAppView.vue'),
    meta: { public: true, standalone: true, title: '应用问答' },
  },
  {
    path: '/embed/:token',
    name: 'embed-app',
    component: () => import('../features/apps/PublishedAppView.vue'),
    meta: { public: true, standalone: true, embed: true, title: '嵌入问答' },
  },
  {
    path: '/',
    redirect: () => {
      const auth = useAuthStore();
      const ws = auth.activeWorkspaceId || 'default';
      return `/workspaces/${ws}/overview`;
    },
  },
  {
    path: '/account',
    name: 'account',
    component: () => import('../features/auth/AccountView.vue'),
    meta: { title: '账号与会话' },
  },
  {
    path: '/workspaces/:workspaceId/overview',
    name: 'overview',
    component: () => import('../features/overview/OverviewView.vue'),
    meta: { title: '工作台' },
  },
  {
    path: '/workspaces/:workspaceId/knowledge-bases',
    name: 'knowledge-bases',
    component: () => import('../features/knowledge-bases/KnowledgeBasesView.vue'),
    meta: { title: '知识库' },
  },
  {
    path: '/knowledge-bases/:knowledgeBaseId/documents',
    name: 'kb-documents',
    component: () => import('../features/documents/DocumentsView.vue'),
    meta: { title: '文档列表' },
  },
  {
    path: '/documents/:documentId',
    name: 'document-detail',
    component: () => import('../features/documents/DocumentDetailView.vue'),
    meta: { title: '文档与证据' },
  },
  {
    path: '/knowledge-bases/:knowledgeBaseId/import',
    name: 'kb-import',
    component: () => import('../features/imports/ImportWizardView.vue'),
    meta: { title: '导入向导' },
  },
  {
    path: '/workspaces/:workspaceId/jobs',
    name: 'jobs',
    component: () => import('../features/jobs/JobsView.vue'),
    meta: { title: '任务中心' },
  },
  {
    path: '/workspaces/:workspaceId/chat/:conversationId?',
    name: 'chat',
    component: () => import('../features/chat/ChatView.vue'),
    meta: { title: '知识问答' },
  },
  {
    path: '/knowledge-bases/:knowledgeBaseId/retrieval',
    name: 'kb-retrieval',
    component: () => import('../features/retrieval/RetrievalTestView.vue'),
    meta: { title: '检索测试' },
  },
  {
    path: '/workspaces/:workspaceId/evaluations',
    name: 'evaluations',
    component: () => import('../features/evaluations/EvaluationsView.vue'),
    meta: { title: '质量评测' },
  },
  {
    path: '/knowledge-bases/:knowledgeBaseId/graph',
    name: 'kb-graph',
    component: () => import('../features/graph/GraphView.vue'),
    meta: { title: '知识图谱' },
  },
  {
    path: '/knowledge-bases/:knowledgeBaseId/sources',
    name: 'kb-sources',
    component: () => import('../features/sources/DataSourcesView.vue'),
    meta: { title: '外部数据源' },
  },
  {
    path: '/workspaces/:workspaceId/workflows/:workflowId?',
    name: 'workflows',
    component: () => import('../features/workflows/WorkflowsView.vue'),
    meta: { title: '工作流' },
  },
  {
    path: '/workspaces/:workspaceId/plugins',
    name: 'plugins',
    component: () => import('../features/plugins/PluginsView.vue'),
    meta: { title: '插件市场' },
  },
  {
    path: '/workspaces/:workspaceId/apps/:appId?',
    name: 'apps',
    component: () => import('../features/apps/AppsView.vue'),
    meta: { title: '应用发布' },
  },
  {
    path: '/workspaces/:workspaceId/logs',
    name: 'logs',
    component: () => import('../features/logs/LogsView.vue'),
    meta: { title: '运行日志与反馈' },
  },
  {
    path: '/workspaces/:workspaceId/settings/:section?',
    name: 'settings',
    component: () => import('../features/settings/SettingsView.vue'),
    meta: { title: '连接与设置' },
  },
];

export const router = createRouter({
  history: createWebHistory(),
  routes,
});

router.beforeEach(async (to) => {
  const auth = useAuthStore();
  if (!auth.initialized) {
    await auth.loadSession();
  }
  if (to.params.workspaceId && typeof to.params.workspaceId === 'string' && to.params.workspaceId !== 'default') {
    auth.setActiveWorkspace(to.params.workspaceId);
  }
  if (to.meta.public) {
    return true;
  }
  if (!auth.isAuthenticated) {
    return { name: 'login', query: { redirect: to.fullPath } };
  }
  if (to.params.workspaceId === 'default' && auth.activeWorkspaceId) {
    return { ...to, params: { ...to.params, workspaceId: auth.activeWorkspaceId } };
  }
  return true;
});
