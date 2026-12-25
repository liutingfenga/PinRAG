<script setup lang="ts">
import { computed, shallowRef } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { MoonOutline, SunnyOutline } from '@vicons/ionicons5';
import { NIcon } from 'naive-ui';
import AppSidebar from './AppSidebar.vue';
import AssistantPanel from './AssistantPanel.vue';
import { useAuthStore } from '../stores/auth';
import { resolveEmbeddingDisplay } from '../utils/format';

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const darkMode = defineModel<boolean>('darkMode', { default: false });
const showQuickChat = shallowRef(true);

const isConnected = computed(() => auth.systemStatus?.status === 'ok');
const embeddingInfo = computed(() => resolveEmbeddingDisplay(auth.systemStatus));
const hideRightDock = computed(
  () => route.name === 'chat' || route.name === 'workflows' || route.name === 'kb-graph',
);

async function onLogout() {
  await auth.logout();
  void router.push('/login');
}
</script>

<template>
  <div class="app-frame" :class="{ 'app-frame-light': !darkMode }">
    <AppSidebar />

    <main class="main-workspace">
      <header class="topbar">
        <div class="topbar-crumb">
          <span>{{ auth.activeWorkspace?.name ?? 'PinRAG' }}</span>
          <span class="crumb-slash">/</span>
          <strong>{{ route.meta.title ?? '工作台' }}</strong>
        </div>
        <div class="topbar-actions">
          <div class="environment-pill" :class="{ 'environment-pill-offline': !isConnected }">
            <span class="environment-pulse"></span>
            {{ isConnected ? embeddingInfo.shortLabel : '离线' }}
          </div>
          <button
            class="quiet-button"
            type="button"
            @click="showQuickChat = !showQuickChat"
          >
            {{ showQuickChat ? '收起问答' : '快捷问答' }}
          </button>
          <button
            class="theme-toggle"
            type="button"
            :aria-label="darkMode ? '切换浅色主题' : '切换深色主题'"
            @click="darkMode = !darkMode"
          >
            <NIcon :size="19"><SunnyOutline v-if="darkMode" /><MoonOutline v-else /></NIcon>
          </button>
          <button class="topbar-user" type="button" @click="onLogout">
            <span class="topbar-avatar">{{ (auth.user?.displayName ?? 'U').slice(0, 1) }}</span>
            <span>退出</span>
          </button>
        </div>
      </header>

      <div class="workspace-columns">
        <div class="main-scroll-area">
          <div class="dashboard-content">
            <RouterView />
          </div>
        </div>
        <AssistantPanel v-if="showQuickChat && !hideRightDock" :connected="isConnected" />
      </div>
    </main>
  </div>
</template>
