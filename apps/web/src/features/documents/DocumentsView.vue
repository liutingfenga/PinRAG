<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { NButton, NCard, NEmpty, NInput, NSelect, NSwitch, NTag, useMessage } from 'naive-ui';
import { deleteJson, getJson, patchJson, postJson } from '../../api/pinrag';
import type { DocumentItem } from '../../types/workbench';
import { formatDateTime } from '../../utils/format';
import { demoDocuments, isDemoMode } from '../../demo/data';

const route = useRoute();
const router = useRouter();
const message = useMessage();

const kbId = computed(() => String(route.params.knowledgeBaseId));
const docs = ref<DocumentItem[]>([]);
const total = shallowRef(0);
const search = shallowRef(String(route.query.search ?? ''));
const loading = shallowRef(false);

// Metadata AND/OR filter builder (F10)
const filterLogic = shallowRef<'AND' | 'OR'>('AND');
const filterField = shallowRef('');
const filterOp = shallowRef('eq');
const filterValue = shallowRef('');
const batchMetaKey = shallowRef('');
const batchMetaVal = shallowRef('');
const selectedIds = ref<string[]>([]);

async function load() {
  loading.value = true;
  try {
    if (isDemoMode()) {
      const query = search.value.trim().toLowerCase();
      docs.value = demoDocuments
        .filter((doc) => doc.knowledgeBaseId === kbId.value)
        .filter((doc) => !query || doc.displayName.toLowerCase().includes(query));
      total.value = docs.value.length;
      return;
    }
    const qs = new URLSearchParams({ limit: '50' });
    if (search.value.trim()) qs.set('search', search.value.trim());
    if (filterField.value.trim() && filterValue.value.trim()) {
      qs.set(
        'metadata',
        JSON.stringify({
          kind: 'group',
          logic: filterLogic.value,
          items: [{ kind: 'condition', field: filterField.value.trim(), op: filterOp.value, value: filterValue.value.trim() }],
        }),
      );
    }
    const res = await getJson<{ items: DocumentItem[]; total: number }>(
      `/v2/knowledge-bases/${kbId.value}/documents?${qs}`,
    );
    docs.value = res.items;
    total.value = res.total;
  } catch (e) {
    message.error(e instanceof Error ? e.message : '加载文档失败');
  } finally {
    loading.value = false;
  }
}

async function toggleEnabled(doc: DocumentItem, enabled: boolean) {
  await patchJson(`/v2/documents/${doc.id}`, { enabled });
  doc.enabled = enabled;
  message.success(enabled ? '已启用检索' : '已停用检索');
}

async function archiveDoc(doc: DocumentItem) {
  await deleteJson(`/v2/documents/${doc.id}`);
  message.success('文档已归档');
  await load();
}

async function applyBatchMetadata() {
  if (!selectedIds.value.length || !batchMetaKey.value.trim()) return;
  await postJson('/v2/documents/batch-metadata', {
    documentIds: selectedIds.value,
    metadata: { [batchMetaKey.value.trim()]: batchMetaVal.value },
  });
  message.success('批量元数据已更新');
  selectedIds.value = [];
  await load();
}

function toggleSelect(id: string) {
  if (selectedIds.value.includes(id)) selectedIds.value = selectedIds.value.filter((x) => x !== id);
  else selectedIds.value = [...selectedIds.value, id];
}

watch([kbId, search], () => {
  void router.replace({ query: { ...route.query, search: search.value || undefined } });
  void load();
}, { immediate: true });
</script>

<template>
  <div class="docs-page">
    <div class="docs-head">
      <div>
        <h2>文档列表</h2>
        <p>共 {{ total }} 个逻辑文档（逻辑文档身份独立于文件名，支持长中文与同名文档）。</p>
      </div>
      <div class="docs-actions">
        <NInput v-model:value="search" placeholder="搜索文档名称" clearable class="search-box" />
        <NButton type="primary" @click="router.push(`/knowledge-bases/${kbId}/import`)">导入向导</NButton>
      </div>
    </div>

    <NCard size="small" title="元数据筛选">
      <div class="filter-bar">
        <NSelect
          v-model:value="filterLogic"
          class="sel-xs"
          :options="[{ label: 'AND', value: 'AND' }, { label: 'OR', value: 'OR' }]"
        />
        <NInput v-model:value="filterField" placeholder="字段名（如 department）" class="inp-sm" />
        <NSelect
          v-model:value="filterOp"
          class="sel-sm"
          :options="[
            { label: '等于', value: 'eq' },
            { label: '不等于', value: 'neq' },
            { label: '包含', value: 'contains' },
          ]"
        />
        <NInput v-model:value="filterValue" placeholder="取值" class="inp-sm" />
        <NButton @click="load">应用筛选</NButton>
      </div>
    </NCard>

    <NCard v-if="selectedIds.length" size="small" title="批量设置元数据">
      <div class="filter-bar">
        <span>已选 {{ selectedIds.length }} 项</span>
        <NInput v-model:value="batchMetaKey" placeholder="字段名" class="inp-sm" />
        <NInput v-model:value="batchMetaVal" placeholder="值" class="inp-sm" />
        <NButton type="primary" @click="applyBatchMetadata">批量更新</NButton>
      </div>
    </NCard>

    <NEmpty v-if="!loading && !docs.length" description="暂无文档，点击导入向导上传文件" />
    <div v-else class="doc-table">
      <div v-for="doc in docs" :key="doc.id" class="doc-row">
        <div class="doc-main">
          <input
            type="checkbox"
            :checked="selectedIds.includes(doc.id)"
            :aria-label="`选择 ${doc.displayName}`"
            @change="toggleSelect(doc.id)"
          />
          <button type="button" class="doc-title-btn" @click="router.push(`/documents/${doc.id}`)">
            <strong>{{ doc.displayName }}</strong>
            <small>{{ doc.originalFilename ?? '无原始文件名' }} · {{ (doc.format ?? '—').toUpperCase() }}</small>
          </button>
        </div>
        <div class="doc-meta">
          <NTag size="small" :type="doc.activeStatus === 'active' ? 'success' : 'warning'">
            {{ doc.activeStatus ?? doc.latestVersionStatus ?? '无版本' }}
          </NTag>
          <NTag v-if="doc.graphBuildStatus && doc.graphBuildStatus !== 'not_enabled'" size="small" type="info">
            图谱:{{ doc.graphBuildStatus }}
          </NTag>
          <span class="muted">{{ doc.versionCount }} 版 · {{ doc.chunkCount }} 切片</span>
          <span class="muted">{{ formatDateTime(doc.updatedAt) }}</span>
          <NSwitch :value="doc.enabled" @update:value="(v) => toggleEnabled(doc, v)" />
          <NButton size="tiny" type="error" tertiary @click="archiveDoc(doc)">归档</NButton>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.docs-page { display: flex; flex-direction: column; gap: 14px; }
.docs-head { display: flex; justify-content: space-between; align-items: flex-end; gap: 12px; flex-wrap: wrap; }
.docs-head h2 { margin: 0 0 4px; }
.docs-head p { margin: 0; color: #64748b; font-size: 13px; }
.docs-actions { display: flex; gap: 8px; }
.search-box { width: 220px; }
.filter-bar { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.sel-xs { width: 90px; }
.sel-sm { width: 110px; }
.inp-sm { width: 180px; }
.doc-table { display: flex; flex-direction: column; gap: 8px; }
.doc-row { display: flex; justify-content: space-between; align-items: center; padding: 12px; border: 1px solid #e2e8f0; border-radius: 10px; background: #fff; gap: 12px; flex-wrap: wrap; }
.doc-main { display: flex; align-items: center; gap: 10px; }
.doc-title-btn { background: none; border: none; text-align: left; cursor: pointer; display: flex; flex-direction: column; }
.doc-title-btn small { color: #64748b; font-size: 12px; }
.doc-meta { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.muted { font-size: 12px; color: #64748b; }
</style>
