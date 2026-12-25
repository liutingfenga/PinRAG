<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue';
import { useRoute } from 'vue-router';
import { NButton, NCard, NTag, useMessage } from 'naive-ui';
import { deleteJson, getJson, patchJson, postJson } from '../../api/pinrag';
import { useAuthStore } from '../../stores/auth';

interface CatalogItem {
  id: string;
  version: string;
  name: string;
  description: string;
  type: string;
  license: string;
  runtime: string;
  permissions: string[];
  sha256Digest: string;
}

interface InstallRow {
  id: string;
  pluginId: string;
  version: string;
  status: string;
  sha256Digest: string;
}

const route = useRoute();
const auth = useAuthStore();
const message = useMessage();
const wsId = computed(() => String(route.params.workspaceId || auth.activeWorkspaceId));

const catalog = ref<CatalogItem[]>([]);
const installs = ref<InstallRow[]>([]);
const testResult = shallowRef('');

async function load() {
  if (!wsId.value || wsId.value === 'default') return;
  const [cat, inst] = await Promise.all([
    getJson<{ items: CatalogItem[] }>('/v2/plugins/catalog'),
    getJson<{ items: InstallRow[] }>(`/v2/plugin-installs?workspaceId=${wsId.value}`),
  ]);
  catalog.value = cat.items;
  installs.value = inst.items;
}

async function install(item: CatalogItem) {
  await postJson('/v2/plugin-installs', {
    workspaceId: wsId.value,
    pluginId: item.id,
    version: item.version,
    permissions: item.permissions,
  });
  message.success(`已安装 ${item.name} v${item.version}`);
  await load();
}

async function toggle(row: InstallRow) {
  const next = row.status === 'enabled' ? 'disabled' : 'enabled';
  await patchJson(`/v2/plugin-installs/${row.id}`, { status: next });
  await load();
}

async function testSandbox(row: InstallRow) {
  const res = await postJson(`/v2/plugin-installs/${row.id}/test`, { input: { ping: 'pinrag' } });
  testResult.value = JSON.stringify(res, null, 2);
}

async function uninstall(row: InstallRow) {
  try {
    await deleteJson(`/v2/plugin-installs/${row.id}`);
    message.success('插件已卸载');
    await load();
  } catch (e) {
    message.error(e instanceof Error ? e.message : '卸载被依赖检查阻止');
  }
}

watch(wsId, () => void load(), { immediate: true });
</script>

<template>
  <div class="plugin-page">
    <header>
      <h2>插件与模板市场</h2>
      <p>自托管目录 + 固定版本与 SHA-256 摘要校验 + 独立沙箱执行器隔离（ADR-003，无 <code>docker.sock</code>）。</p>
    </header>

    <div class="grid">
      <NCard v-for="item in catalog" :key="`${item.id}@${item.version}`" :title="item.name" size="small">
        <template #header-extra>
          <NTag size="small">{{ item.type }}</NTag>
          <NTag size="small" type="info" class="gap">v{{ item.version }}</NTag>
        </template>
        <p class="desc">{{ item.description }}</p>
        <p class="meta">许可：{{ item.license }} · 运行时：{{ item.runtime }} · 摘要：{{ item.sha256Digest.slice(0, 12) }}…</p>
        <div class="perms">
          <NTag v-for="p in item.permissions" :key="p" size="tiny" type="warning">{{ p }}</NTag>
        </div>
        <NButton size="small" type="primary" class="mt" @click="install(item)">安装</NButton>
      </NCard>
    </div>

    <NCard title="已安装实例" size="small">
      <div v-for="row in installs" :key="row.id" class="inst-row">
        <div>
          <strong>{{ row.pluginId }}</strong> <NTag size="tiny">v{{ row.version }}</NTag>
          <NTag size="tiny" :type="row.status === 'enabled' ? 'success' : 'default'" class="gap">{{ row.status }}</NTag>
        </div>
        <div class="btns">
          <NButton size="tiny" @click="toggle(row)">{{ row.status === 'enabled' ? '停用' : '启用' }}</NButton>
          <NButton size="tiny" type="info" @click="testSandbox(row)">沙箱测试</NButton>
          <NButton size="tiny" type="error" tertiary @click="uninstall(row)">卸载</NButton>
        </div>
      </div>
      <pre v-if="testResult" class="pre">{{ testResult }}</pre>
    </NCard>
  </div>
</template>

<style scoped>
.plugin-page { display: flex; flex-direction: column; gap: 14px; }
.plugin-page h2 { margin: 0 0 4px; }
.plugin-page p { margin: 0; font-size: 13px; color: #64748b; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 12px; }
.desc { font-size: 13px; margin-bottom: 6px; }
.meta { font-size: 11px; color: #64748b; margin-bottom: 6px; }
.perms { display: flex; gap: 6px; flex-wrap: wrap; }
.gap { margin-left: 6px; }
.mt { margin-top: 10px; }
.inst-row { display: flex; justify-content: space-between; align-items: center; padding: 8px 0; border-bottom: 1px solid #f1f5f9; }
.btns { display: flex; gap: 6px; }
.pre { margin-top: 10px; font-size: 12px; background: #f8fafc; padding: 8px; border-radius: 6px; overflow-x: auto; }
</style>
