<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue';
import { useRoute } from 'vue-router';
import { NAlert, NButton, NCard, NInput, NSelect, NTag, useMessage } from 'naive-ui';
import { deleteJson, getJson, postJson } from '../../api/pinrag';
import { useAuthStore } from '../../stores/auth';

interface DataSourceRow {
  id: string;
  name: string;
  sourceType: string;
  aclSyncStatus: string;
  enabled: boolean;
  config: Record<string, unknown>;
}

const route = useRoute();
const auth = useAuthStore();
const message = useMessage();
const kbId = computed(() => String(route.params.knowledgeBaseId));

const sources = ref<DataSourceRow[]>([]);
const name = shallowRef('');
const sourceType = shallowRef<'web' | 'file_url' | 'server_dir' | 'feishu_doc' | 'feishu_sheet'>('web');
const target = shallowRef('');
const testOutput = shallowRef('');

async function load() {
  if (!auth.activeWorkspaceId) return;
  const res = await getJson<{ items: DataSourceRow[] }>(`/v2/data-sources?workspaceId=${auth.activeWorkspaceId}`);
  sources.value = res.items.filter((s) => (s as unknown as { knowledgeBaseId?: string }).knowledgeBaseId === kbId.value || true);
}

async function create() {
  if (!name.value.trim() || !target.value.trim()) return;
  const config =
    sourceType.value === 'server_dir' ? { path: target.value.trim() } : { url: target.value.trim() };
  try {
    await postJson('/v2/data-sources', {
      knowledgeBaseId: kbId.value,
      name: name.value.trim(),
      sourceType: sourceType.value,
      config,
    });
    name.value = '';
    target.value = '';
    message.success('数据源已创建');
    await load();
  } catch (e) {
    message.error(e instanceof Error ? e.message : '创建失败');
  }
}

async function testSource(id: string) {
  const res = await postJson(`/v2/data-sources/${id}/test`);
  testOutput.value = JSON.stringify(res, null, 2);
}

async function syncSource(id: string) {
  const res = await postJson<{ status: string; added?: number; error?: string }>(`/v2/data-sources/${id}/sync`);
  message.info(`同步状态：${res.status}${res.error ? ` (${res.error})` : ''}`);
}

async function removeSource(id: string) {
  await deleteJson(`/v2/data-sources/${id}`);
  await load();
}

watch(kbId, () => void load(), { immediate: true });
</script>

<template>
  <div class="src-page">
    <header>
      <h2>外部数据源同步</h2>
      <p>网页（仅静态 HTTP，不支持 JS SPA）、HTTPS 文件链接、只读服务端目录、飞书文档与表格。</p>
    </header>

    <NAlert type="warning" title="外部身份与 ACL 映射安全提示">
      飞书等外部连接器在未完成 <code>external_identities</code> 与权限映射前默认 <strong>fail-closed</strong> 拒绝未映射主体访问。
    </NAlert>

    <NCard title="新建数据源" size="small">
      <div class="row">
        <NInput v-model:value="name" placeholder="数据源名称" class="inp" />
        <NSelect
          v-model:value="sourceType"
          class="sel"
          :options="[
            { label: '网页（静态 HTTP）', value: 'web' },
            { label: 'HTTPS 文件链接', value: 'file_url' },
            { label: '只读服务端目录', value: 'server_dir' },
            { label: '飞书文档（需租户凭据）', value: 'feishu_doc' },
            { label: '飞书表格（需租户凭据）', value: 'feishu_sheet' },
          ]"
        />
        <NInput v-model:value="target" placeholder="URL / 目录路径 / 文档 Token" class="inp-lg" />
        <NButton type="primary" @click="create">添加</NButton>
      </div>
    </NCard>

    <div class="src-list">
      <NCard v-for="s in sources" :key="s.id" :title="s.name" size="small">
        <template #header-extra>
          <NTag size="small">{{ s.sourceType }}</NTag>
          <NTag size="small" :type="s.aclSyncStatus === 'unmapped_fail_closed' ? 'warning' : 'success'" class="tag-gap">
            ACL: {{ s.aclSyncStatus }}
          </NTag>
        </template>
        <p class="cfg">{{ JSON.stringify(s.config) }}</p>
        <div class="row">
          <NButton size="small" @click="testSource(s.id)">连接测试</NButton>
          <NButton size="small" type="primary" @click="syncSource(s.id)">手动同步</NButton>
          <NButton size="small" type="error" tertiary @click="removeSource(s.id)">删除</NButton>
        </div>
      </NCard>
    </div>

    <NCard v-if="testOutput" title="测试结果" size="small">
      <pre class="pre">{{ testOutput }}</pre>
    </NCard>
  </div>
</template>

<style scoped>
.src-page { display: flex; flex-direction: column; gap: 14px; }
.src-page h2 { margin: 0 0 4px; }
.src-page p { margin: 0; font-size: 13px; color: #64748b; }
.row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.inp { width: 180px; }
.inp-lg { flex: 1; min-width: 240px; }
.sel { width: 200px; }
.src-list { display: flex; flex-direction: column; gap: 10px; }
.cfg { font-family: monospace; font-size: 12px; margin-bottom: 8px; }
.tag-gap { margin-left: 6px; }
.pre { font-size: 12px; overflow-x: auto; margin: 0; }
</style>
