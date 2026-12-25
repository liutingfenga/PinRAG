<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue';
import { useRoute } from 'vue-router';
import { NAlert, NButton, NCard, NCheckbox, NInput, NSelect, NTag, useMessage } from 'naive-ui';
import { deleteJson, getJson, postJson } from '../../api/pinrag';
import { useAuthStore } from '../../stores/auth';
import type { KnowledgeBase } from '../../types/workbench';

interface AppRow {
  id: string;
  name: string;
  description: string;
  accessMode: string;
  status: string;
  revision: number;
  publishToken: string | null;
  requiredCapabilities: string[];
}

interface ApiKeyRow {
  id: string;
  name: string;
  prefix: string;
  revokedAt: string | null;
}

const route = useRoute();
const auth = useAuthStore();
const message = useMessage();
const wsId = computed(() => String(route.params.workspaceId || auth.activeWorkspaceId));

const apps = ref<AppRow[]>([]);
const kbs = ref<KnowledgeBase[]>([]);
const apiKeys = ref<ApiKeyRow[]>([]);
const name = shallowRef('');
const selectedKbs = ref<string[]>([]);
const accessMode = shallowRef<'authenticated' | 'guest_public'>('authenticated');
const requiresGraph = shallowRef(false);
const keyName = shallowRef('');
const newKeyOnce = shallowRef('');
const debugToken = shallowRef('');
const debugQ = shallowRef('CS-01 在线客服首次响应时限');
const debugOut = shallowRef('');

async function load() {
  if (!wsId.value || wsId.value === 'default') return;
  const [aRes, kRes, keyRes] = await Promise.all([
    getJson<{ items: AppRow[] }>(`/v2/apps?workspaceId=${wsId.value}`),
    getJson<{ items: KnowledgeBase[] }>(`/v2/knowledge-bases?workspaceId=${wsId.value}`),
    getJson<{ items: ApiKeyRow[] }>(`/v2/api-keys?workspaceId=${wsId.value}`).catch(() => ({ items: [] })),
  ]);
  apps.value = aRes.items;
  kbs.value = kRes.items;
  apiKeys.value = keyRes.items;
}

async function createApp() {
  if (!name.value.trim() || !selectedKbs.value.length) return;
  await postJson('/v2/apps', {
    workspaceId: wsId.value,
    name: name.value.trim(),
    knowledgeBaseIds: selectedKbs.value,
    accessMode: accessMode.value,
    requiredCapabilities: requiresGraph.value ? ['graph_ready'] : [],
  });
  name.value = '';
  message.success('应用草稿已创建');
  await load();
}

async function publish(id: string) {
  try {
    const res = await postJson<{ token: string }>(`/v2/apps/${id}/publish`);
    debugToken.value = res.token;
    message.success('应用已发布');
    await load();
  } catch (e) {
    message.error(e instanceof Error ? e.message : '发布失败');
  }
}

async function unpublish(id: string) {
  await postJson(`/v2/apps/${id}/unpublish`);
  message.success('应用已停用');
  await load();
}

async function createKey() {
  if (!keyName.value.trim()) return;
  const res = await postJson<{ key: string }>('/v2/api-keys', {
    workspaceId: wsId.value,
    name: keyName.value.trim(),
  });
  newKeyOnce.value = res.key;
  keyName.value = '';
  await load();
}

async function revokeKey(id: string) {
  await deleteJson(`/v2/api-keys/${id}`);
  await load();
}

async function runDebug() {
  if (!debugToken.value.trim()) return;
  const res = await postJson(`/v2/published-apps/${encodeURIComponent(debugToken.value.trim())}/questions`, {
    question: debugQ.value,
  });
  debugOut.value = JSON.stringify(res, null, 2);
}

watch(wsId, () => void load(), { immediate: true });
</script>

<template>
  <div class="apps-page">
    <header>
      <h2>应用发布与 API 调试</h2>
      <p>独立问答 <code>/p/:token</code>、嵌入 iframe <code>/embed/:token</code>、PG 原子限流与范围化 API Key（仅创建时显示一次）。</p>
    </header>

    <NCard title="新建应用" size="small">
      <div class="row">
        <NInput v-model:value="name" placeholder="应用名称" class="inp" />
        <NSelect
          v-model:value="selectedKbs"
          multiple
          placeholder="选择知识库范围"
          class="sel-lg"
          :options="kbs.map((k) => ({ label: k.name, value: k.id }))"
        />
        <NSelect
          v-model:value="accessMode"
          class="sel"
          :options="[
            { label: '需登录（按调用者权限）', value: 'authenticated' },
            { label: '访客公开（仅发布范围）', value: 'guest_public' },
          ]"
        />
        <NCheckbox v-model:checked="requiresGraph">要求图谱就绪</NCheckbox>
        <NButton type="primary" @click="createApp">创建</NButton>
      </div>
    </NCard>

    <div class="app-list">
      <NCard v-for="a in apps" :key="a.id" :title="a.name" size="small">
        <template #header-extra>
          <NTag size="small" :type="a.status === 'published' ? 'success' : 'default'">{{ a.status }}</NTag>
          <NTag size="small" class="gap">{{ a.accessMode }}</NTag>
        </template>
        <p v-if="a.publishToken" class="links">
          独立入口：<a :href="`/p/${a.publishToken}`" target="_blank">/p/{{ a.publishToken }}</a> ·
          嵌入地址：<code>/embed/{{ a.publishToken }}</code>
        </p>
        <div class="row">
          <NButton size="small" type="primary" @click="publish(a.id)">发布版本</NButton>
          <NButton v-if="a.status === 'published'" size="small" type="error" @click="unpublish(a.id)">停用</NButton>
        </div>
      </NCard>
    </div>

    <NCard title="API Key 管理" size="small">
      <div class="row">
        <NInput v-model:value="keyName" placeholder="Key 名称" class="inp" />
        <NButton type="primary" @click="createKey">生成 API Key</NButton>
      </div>
      <NAlert v-if="newKeyOnce" type="warning" title="请立即复制，此密钥不会再次显示" class="mt">
        <code>{{ newKeyOnce }}</code>
      </NAlert>
      <div v-for="k in apiKeys" :key="k.id" class="key-row">
        <span><strong>{{ k.name }}</strong> · <code>{{ k.prefix }}…</code></span>
        <NButton v-if="!k.revokedAt" size="tiny" type="error" @click="revokeKey(k.id)">撤销</NButton>
        <NTag v-else size="tiny">已撤销</NTag>
      </div>
    </NCard>

    <NCard title="发布接口在线调试" size="small">
      <div class="row">
        <NInput v-model:value="debugToken" placeholder="发布 token" class="inp" />
        <NInput v-model:value="debugQ" placeholder="测试问题" class="sel-lg" />
        <NButton type="primary" @click="runDebug">发送请求</NButton>
      </div>
      <pre v-if="debugOut" class="pre">{{ debugOut }}</pre>
    </NCard>
  </div>
</template>

<style scoped>
.apps-page { display: flex; flex-direction: column; gap: 14px; }
.apps-page h2 { margin: 0 0 4px; }
.apps-page p { margin: 0; font-size: 13px; color: #64748b; }
.row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.inp { width: 200px; }
.sel { width: 190px; }
.sel-lg { flex: 1; min-width: 220px; }
.app-list { display: flex; flex-direction: column; gap: 10px; }
.links { font-size: 12px; margin-bottom: 8px; }
.gap { margin-left: 6px; }
.mt { margin-top: 8px; }
.key-row { display: flex; justify-content: space-between; padding: 6px 0; border-bottom: 1px solid #f1f5f9; }
.pre { margin-top: 10px; font-size: 12px; background: #f8fafc; padding: 8px; border-radius: 6px; overflow-x: auto; }
</style>
