<script setup lang="ts">
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  AppsOutline,
  BookOutline,
  ChatbubbleEllipsesOutline,
  CloudDownloadOutline,
  DocumentTextOutline,
  ExtensionPuzzleOutline,
  FlaskOutline,
  GitNetworkOutline,
  GridOutline,
  ListOutline,
  PersonOutline,
  SearchOutline,
  SettingsOutline,
  ShareSocialOutline,
  TimeOutline,
} from '@vicons/ionicons5';
import { NIcon } from 'naive-ui';
import { useAuthStore } from '../stores/auth';

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

const wsId = computed(() => {
  const param = route.params.workspaceId;
  return typeof param === 'string' && param !== 'default'
    ? param
    : auth.activeWorkspaceId || 'default';
});
const kbId = computed(() =>
  typeof route.params.knowledgeBaseId === 'string' ? route.params.knowledgeBaseId : '',
);

const workspaceLinks = computed(() => [
  { label: '工作台', name: 'overview', icon: GridOutline, to: `/workspaces/${wsId.value}/overview` },
  { label: '知识库', name: 'knowledge-bases', icon: BookOutline, to: `/workspaces/${wsId.value}/knowledge-bases` },
  { label: '任务中心', name: 'jobs', icon: TimeOutline, to: `/workspaces/${wsId.value}/jobs` },
  { label: '知识问答', name: 'chat', icon: ChatbubbleEllipsesOutline, to: `/workspaces/${wsId.value}/chat` },
  { label: '质量评测', name: 'evaluations', icon: FlaskOutline, to: `/workspaces/${wsId.value}/evaluations` },
  { label: '工作流', name: 'workflows', icon: GitNetworkOutline, to: `/workspaces/${wsId.value}/workflows` },
  { label: '插件市场', name: 'plugins', icon: ExtensionPuzzleOutline, to: `/workspaces/${wsId.value}/plugins` },
  { label: '应用发布', name: 'apps', icon: AppsOutline, to: `/workspaces/${wsId.value}/apps` },
  { label: '运行日志', name: 'logs', icon: ListOutline, to: `/workspaces/${wsId.value}/logs` },
]);

const kbSubLinks = computed(() =>
  kbId.value
    ? [
        { label: '文档列表', name: 'kb-documents', icon: DocumentTextOutline, to: `/knowledge-bases/${kbId.value}/documents` },
        { label: '导入向导', name: 'kb-import', icon: CloudDownloadOutline, to: `/knowledge-bases/${kbId.value}/import` },
        { label: '检索测试', name: 'kb-retrieval', icon: SearchOutline, to: `/knowledge-bases/${kbId.value}/retrieval` },
        { label: '知识图谱', name: 'kb-graph', icon: ShareSocialOutline, to: `/knowledge-bases/${kbId.value}/graph` },
        { label: '外部数据源', name: 'kb-sources', icon: CloudDownloadOutline, to: `/knowledge-bases/${kbId.value}/sources` },
      ]
    : [],
);

function go(to: string) {
  void router.push(to);
}
</script>

<template>
  <aside class="sidebar">
    <button class="brand" type="button" aria-label="PinRAG 工作台" @click="go(`/workspaces/${wsId}/overview`)">
      <span class="brand-mark"><span></span><span></span><span></span></span>
      <span class="brand-name">Pin<span>RAG</span></span>
      <span class="brand-edition">v2</span>
    </button>

    <button class="workspace-switcher" type="button" @click="go(`/workspaces/${wsId}/settings/workspace`)">
      <span class="workspace-avatar">{{ (auth.activeWorkspace?.name ?? 'P').slice(0, 1) }}</span>
      <span class="workspace-copy">
        <strong>{{ auth.activeWorkspace?.name ?? '默认工作空间' }}</strong>
        <small>角色 · {{ auth.activeRole }}</small>
      </span>
    </button>

    <div class="sidebar-section">
      <p class="sidebar-label">工作空间</p>
      <nav class="sidebar-nav" aria-label="主导航">
        <button
          v-for="item in workspaceLinks"
          :key="item.name"
          type="button"
          class="nav-link"
          :class="{ 'nav-link-active': route.name === item.name }"
          @click="go(item.to)"
        >
          <NIcon :size="16"><component :is="item.icon" /></NIcon>
          <span>{{ item.label }}</span>
        </button>
      </nav>
    </div>

    <div v-if="kbSubLinks.length" class="sidebar-section">
      <p class="sidebar-label">当前知识库</p>
      <nav class="sidebar-nav" aria-label="知识库导航">
        <button
          v-for="item in kbSubLinks"
          :key="item.name"
          type="button"
          class="nav-link"
          :class="{ 'nav-link-active': route.name === item.name }"
          @click="go(item.to)"
        >
          <NIcon :size="16"><component :is="item.icon" /></NIcon>
          <span>{{ item.label }}</span>
        </button>
      </nav>
    </div>

    <div class="sidebar-bottom">
      <button
        class="nav-link sidebar-settings"
        type="button"
        :class="{ 'nav-link-active': route.name === 'settings' }"
        @click="go(`/workspaces/${wsId}/settings/models`)"
      >
        <NIcon :size="16"><SettingsOutline /></NIcon><span>连接与设置</span>
      </button>
      <button class="nav-link sidebar-settings" type="button" @click="go('/account')">
        <NIcon :size="16"><PersonOutline /></NIcon>
        <span>{{ auth.user?.displayName ?? '账号' }}</span>
      </button>
    </div>
  </aside>
</template>
