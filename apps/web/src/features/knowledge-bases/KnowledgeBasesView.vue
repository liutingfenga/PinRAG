<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { NButton, NCard, NCheckbox, NEmpty, NInput, NModal, NTag, useMessage } from 'naive-ui';
import { getJson, postJson } from '../../api/pinrag';
import { useAuthStore } from '../../stores/auth';
import type { KnowledgeBase } from '../../types/workbench';
import { demoKnowledgeBases, isDemoMode } from '../../demo/data';

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const message = useMessage();

const items = ref<KnowledgeBase[]>([]);
const search = shallowRef(String(route.query.q ?? ''));
const loading = shallowRef(false);
const showCreate = shallowRef(false);
const formName = shallowRef('');
const formDesc = shallowRef('');
const formRestricted = shallowRef(false);
const formAutoPublish = shallowRef(true);
const formGraph = shallowRef(false);

const wsId = computed(() => String(route.params.workspaceId || auth.activeWorkspaceId));
const filtered = computed(() => {
  const q = search.value.trim().toLowerCase();
  return q ? items.value.filter((k) => k.name.toLowerCase().includes(q) || k.description.toLowerCase().includes(q)) : items.value;
});

async function load() {
  if (isDemoMode()) {
    items.value = demoKnowledgeBases.map((item) => ({ ...item }));
    loading.value = false;
    return;
  }
  if (!wsId.value || wsId.value === 'default') return;
  loading.value = true;
  try {
    const res = await getJson<{ items: KnowledgeBase[] }>(`/v2/knowledge-bases?workspaceId=${encodeURIComponent(wsId.value)}`);
    items.value = res.items;
  } catch (e) {
    message.error(e instanceof Error ? e.message : '加载知识库失败');
  } finally {
    loading.value = false;
  }
}

async function createKb() {
  if (!formName.value.trim()) return;
  try {
    if (isDemoMode()) {
      const created: KnowledgeBase = {
        id: `demo-kb-${Date.now()}`,
        workspaceId: wsId.value,
        name: formName.value.trim(),
        description: formDesc.value.trim(),
        icon: 'folder',
        restricted: formRestricted.value,
        autoPublish: formAutoPublish.value,
        graphEnabled: formGraph.value,
        annotationRevision: 1,
        metadataRevision: 1,
        graphRevision: formGraph.value ? 1 : 0,
        aclRevision: 1,
        documentCount: 0,
        activeVersionCount: 0,
        updatedAt: new Date().toISOString(),
      };
      items.value = [created, ...items.value];
      showCreate.value = false;
      formName.value = '';
      formDesc.value = '';
      message.success('演示知识库已创建');
      return;
    }
    await postJson('/v2/knowledge-bases', {
      workspaceId: wsId.value,
      name: formName.value.trim(),
      description: formDesc.value.trim(),
      restricted: formRestricted.value,
      autoPublish: formAutoPublish.value,
      graphEnabled: formGraph.value,
    });
    showCreate.value = false;
    formName.value = '';
    formDesc.value = '';
    message.success('知识库已创建');
    await load();
  } catch (e) {
    message.error(e instanceof Error ? e.message : '创建失败');
  }
}

watch(search, (q) => {
  void router.replace({ query: { ...route.query, q: q || undefined } });
});
watch(wsId, () => void load(), { immediate: true });
</script>

<template>
  <div class="kb-page">
    <div class="kb-head">
      <div>
        <h2>知识库</h2>
        <p>多知识库授权隔离；每个知识库独立维护元数据修订、注释修订、图谱修订与索引修订。</p>
      </div>
      <div class="kb-actions">
        <NInput v-model:value="search" placeholder="搜索知识库" clearable class="kb-search" />
        <NButton type="primary" @click="showCreate = true">新建知识库</NButton>
      </div>
    </div>

    <NEmpty v-if="!loading && !filtered.length" description="暂无可访问的知识库" />
    <div class="kb-grid">
      <NCard v-for="kb in filtered" :key="kb.id" :title="kb.name" class="kb-card">
        <template #header-extra>
          <NTag size="small" :type="kb.restricted ? 'warning' : 'success'">
            {{ kb.restricted ? '受限授权' : '空间可见' }}
          </NTag>
        </template>
        <p class="kb-desc">{{ kb.description || '暂无描述' }}</p>
        <div class="kb-stats">
          <span>文档 {{ kb.documentCount ?? 0 }}</span>
          <span>生效版本 {{ kb.activeVersionCount ?? 0 }}</span>
          <span>ACL r{{ kb.aclRevision }}</span>
          <NTag v-if="kb.graphEnabled" size="tiny" type="info">图谱已启用</NTag>
        </div>
        <div class="kb-links">
          <NButton size="small" type="primary" secondary @click="router.push(`/knowledge-bases/${kb.id}/documents`)">文档</NButton>
          <NButton size="small" @click="router.push(`/knowledge-bases/${kb.id}/import`)">导入</NButton>
          <NButton size="small" @click="router.push(`/knowledge-bases/${kb.id}/retrieval`)">检索测试</NButton>
          <NButton size="small" @click="router.push(`/knowledge-bases/${kb.id}/graph`)">图谱</NButton>
          <NButton size="small" @click="router.push(`/knowledge-bases/${kb.id}/sources`)">数据源</NButton>
        </div>
      </NCard>
    </div>

    <NModal v-model:show="showCreate" preset="card" title="新建知识库" class="modal-narrow">
      <div class="form-stack">
        <NInput v-model:value="formName" placeholder="知识库名称（支持中文）" />
        <NInput v-model:value="formDesc" type="textarea" placeholder="描述" />
        <NCheckbox v-model:checked="formRestricted">仅显式授权成员可访问</NCheckbox>
        <NCheckbox v-model:checked="formAutoPublish">解析成功后自动发布生效版本</NCheckbox>
        <NCheckbox v-model:checked="formGraph">启用异步实体知识图谱构建（不阻塞基础发布）</NCheckbox>
        <NButton type="primary" @click="createKb">创建</NButton>
      </div>
    </NModal>
  </div>
</template>

<style scoped>
.kb-page { display: flex; flex-direction: column; gap: 16px; }
.kb-head { display: flex; justify-content: space-between; align-items: flex-end; gap: 12px; flex-wrap: wrap; }
.kb-head h2 { margin: 0 0 4px; }
.kb-head p { margin: 0; color: #64748b; font-size: 13px; }
.kb-actions { display: flex; gap: 8px; }
.kb-search { width: 220px; }
.kb-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 14px; }
.kb-desc { font-size: 13px; color: #475569; min-height: 20px; }
.kb-stats { display: flex; gap: 10px; align-items: center; font-size: 12px; color: #64748b; margin-bottom: 12px; }
.kb-links { display: flex; gap: 6px; flex-wrap: wrap; }
.form-stack { display: flex; flex-direction: column; gap: 12px; }
.modal-narrow { max-width: 460px; }
</style>
