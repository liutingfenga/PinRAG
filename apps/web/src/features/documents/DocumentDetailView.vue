<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue';
import { useRoute } from 'vue-router';
import { NAlert, NButton, NCard, NInput, NSwitch, NTabPane, NTabs, NTag, useMessage } from 'naive-ui';
import { getJson, patchJson, postJson } from '../../api/pinrag';
import { formatDateTime, formatLocationLabel, originLabel, reviewStatusLabel } from '../../utils/format';

interface VersionRow {
  id: string;
  seq: number;
  displayName: string;
  originalFilename: string | null;
  format: string;
  status: string;
  graphBuildStatus: string;
  chunkCount: number;
  error: string | null;
  createdAt: string;
  publishedAt: string | null;
}

interface ChunkRow {
  id: string;
  blockId: string | null;
  text: string;
  location: Record<string, unknown>;
  enabled: boolean;
  evidenceOrigin: string;
  reviewStatus: string;
  engine: string;
  engineVersion: string;
  ocrConfidence: number | null;
  extraKeywords: string[];
}

const route = useRoute();
const message = useMessage();
const docId = computed(() => String(route.params.documentId));

const doc = ref<{ id: string; displayName: string; originalFilename: string | null; knowledgeBaseId: string; enabled: boolean } | null>(null);
const versions = ref<VersionRow[]>([]);
const selectedVersionId = shallowRef('');
const chunks = ref<ChunkRow[]>([]);
const blocks = ref<Array<{ id: string; blockId: string; text: string; kind: string; location: Record<string, unknown>; evidenceOrigin: string; reviewStatus: string }>>([]);
const fallbackNotice = shallowRef<string | null>(null);
const highlightedBlockId = shallowRef<string | null>(null);
const chunkSearch = shallowRef('');
const diffItems = ref<Array<{ status: string; anchorKey: string; oldText?: string; newText?: string }>>([]);
const keywordDraft = shallowRef('');

async function loadDocument() {
  try {
    doc.value = await getJson(`/v2/documents/${docId.value}`);
    const vRes = await getJson<{ items: VersionRow[] }>(`/v2/documents/${docId.value}/versions`);
    versions.value = vRes.items;
    const requested = typeof route.query.versionId === 'string' ? route.query.versionId : '';
    const active = vRes.items.find((v) => v.status === 'active') ?? vRes.items[0];
    selectedVersionId.value = requested || active?.id || '';
  } catch (e) {
    message.error(e instanceof Error ? e.message : '加载文档失败');
  }
}

async function loadVersionContent(verId: string) {
  if (!verId) return;
  const qs = new URLSearchParams({ limit: '100' });
  if (chunkSearch.value.trim()) qs.set('search', chunkSearch.value.trim());
  const [preview, chRes] = await Promise.all([
    getJson<{ blocks: typeof blocks.value; fallbackNotice: string | null }>(`/v2/versions/${verId}/preview`),
    getJson<{ items: ChunkRow[] }>(`/v2/versions/${verId}/chunks?${qs}`),
  ]);
  blocks.value = preview.blocks;
  fallbackNotice.value = preview.fallbackNotice;
  chunks.value = chRes.items;
  if (typeof route.query.chunkId === 'string') {
    const match = chRes.items.find((c) => c.id === route.query.chunkId);
    if (match?.blockId) highlightedBlockId.value = match.blockId;
  }
}

async function toggleChunk(ch: ChunkRow, enabled: boolean) {
  await patchJson(`/v2/chunks/${ch.id}/annotations`, { enabled });
  ch.enabled = enabled;
  message.success('切片状态已更新（已递增注释修订号）');
}

async function addKeyword(ch: ChunkRow) {
  const kw = keywordDraft.value.trim();
  if (!kw) return;
  const next = [...new Set([...(ch.extraKeywords ?? []), kw])];
  await patchJson(`/v2/chunks/${ch.id}/annotations`, { extraKeywords: next });
  ch.extraKeywords = next;
  keywordDraft.value = '';
  message.success('已添加附加关键词');
}

async function reviewBlock(blockId: string, reviewStatus: 'approved' | 'rejected') {
  await patchJson(`/v2/parse-blocks/${blockId}/review`, { reviewStatus });
  message.success(`已标记为 ${reviewStatusLabel(reviewStatus)}`);
  await loadVersionContent(selectedVersionId.value);
}

async function publishVersion(verId: string) {
  await postJson(`/v2/versions/${verId}/publish`);
  message.success('版本已发布生效');
  await loadDocument();
}

async function rollbackVersion(verId: string) {
  await postJson(`/v2/versions/${verId}/rollback`);
  message.success('已从历史版本创建新的回滚版本并入队');
  await loadDocument();
}

async function loadDiff() {
  if (!selectedVersionId.value) return;
  const res = await getJson<{ changes: typeof diffItems.value }>(`/v2/versions/${selectedVersionId.value}/diff`);
  diffItems.value = res.changes;
}

watch(docId, () => void loadDocument(), { immediate: true });
watch([selectedVersionId, chunkSearch], () => void loadVersionContent(selectedVersionId.value));
</script>

<template>
  <div class="detail-page">
    <header class="detail-head">
      <div>
        <h2>{{ doc?.displayName ?? '文档详情' }}</h2>
        <p>原始文件名：{{ doc?.originalFilename ?? '信息缺失' }} · 逻辑文档 ID：<code>{{ docId }}</code></p>
      </div>
      <div class="detail-actions">
        <a v-if="selectedVersionId" class="download-link" :href="`/api/v2/versions/${selectedVersionId}/original`" target="_blank" rel="noopener">
          打开原件（Range 支持）
        </a>
      </div>
    </header>

    <NAlert v-if="fallbackNotice" type="info" :title="fallbackNotice" />

    <NTabs type="line" animated>
      <NTabPane name="evidence" tab="原文与切片双栏联动">
        <div class="split-viewer">
          <NCard size="small" title="原文结构化预览" class="pane">
            <div
              v-for="blk in blocks"
              :key="blk.id"
              class="block-item"
              :class="{ 'block-highlighted': highlightedBlockId === blk.blockId }"
              @click="highlightedBlockId = blk.blockId"
            >
              <div class="block-meta">
                <NTag size="tiny">{{ formatLocationLabel(blk.location) }}</NTag>
                <NTag size="tiny" :type="blk.evidenceOrigin === 'vlm_description' ? 'warning' : 'info'">
                  {{ originLabel(blk.evidenceOrigin) }}
                </NTag>
                <NTag size="tiny" :type="blk.reviewStatus === 'approved' ? 'success' : 'warning'">
                  {{ reviewStatusLabel(blk.reviewStatus) }}
                </NTag>
              </div>
              <p class="block-text">{{ blk.text }}</p>
              <div v-if="blk.reviewStatus === 'unreviewed'" class="review-actions">
                <NButton size="tiny" type="success" @click.stop="reviewBlock(blk.id, 'approved')">人工通过</NButton>
                <NButton size="tiny" type="error" @click.stop="reviewBlock(blk.id, 'rejected')">驳回</NButton>
              </div>
            </div>
          </NCard>

          <NCard size="small" title="切片列表与注释" class="pane">
            <NInput v-model:value="chunkSearch" placeholder="搜索切片内容" clearable class="chunk-search" />
            <div
              v-for="ch in chunks"
              :key="ch.id"
              class="chunk-item"
              :class="{ 'block-highlighted': ch.blockId && highlightedBlockId === ch.blockId }"
              @click="ch.blockId && (highlightedBlockId = ch.blockId)"
            >
              <div class="chunk-head">
                <NTag size="tiny">{{ formatLocationLabel(ch.location) }}</NTag>
                <NTag size="tiny" :type="ch.reviewStatus === 'approved' ? 'success' : 'warning'">
                  {{ originLabel(ch.evidenceOrigin) }} · {{ reviewStatusLabel(ch.reviewStatus) }}
                </NTag>
                <NSwitch :value="ch.enabled" size="small" @update:value="(v) => toggleChunk(ch, v)" />
              </div>
              <p class="block-text">{{ ch.text }}</p>
              <div class="kw-row">
                <NTag v-for="kw in ch.extraKeywords" :key="kw" size="tiny" type="info">{{ kw }}</NTag>
                <NInput v-model:value="keywordDraft" size="tiny" placeholder="附加关键词" class="kw-inp" @keydown.enter="addKeyword(ch)" />
              </div>
            </div>
          </NCard>
        </div>
      </NTabPane>

      <NTabPane name="versions" tab="版本时间线">
        <div class="ver-list">
          <div v-for="v in versions" :key="v.id" class="ver-row">
            <div>
              <strong>v{{ v.seq }} · {{ v.displayName }}</strong>
              <NTag size="small" :type="v.status === 'active' ? 'success' : v.status === 'failed' ? 'error' : 'default'" class="tag-gap">
                {{ v.status }}
              </NTag>
              <NTag size="small" type="info" class="tag-gap">图谱：{{ v.graphBuildStatus }}</NTag>
              <div class="ver-meta">{{ formatDateTime(v.createdAt) }} · {{ v.chunkCount }} 切片 · {{ v.error ?? '无异常' }}</div>
            </div>
            <div class="ver-actions">
              <NButton size="small" @click="selectedVersionId = v.id">预览</NButton>
              <NButton v-if="v.status === 'ready'" size="small" type="primary" @click="publishVersion(v.id)">发布</NButton>
              <NButton v-if="v.status === 'archived'" size="small" @click="rollbackVersion(v.id)">回滚（新建版本）</NButton>
            </div>
          </div>
        </div>
      </NTabPane>

      <NTabPane name="diff" tab="版本差异">
        <NButton class="diff-btn" @click="loadDiff">对比当前版本与上一版本</NButton>
        <div v-for="d in diffItems" :key="d.anchorKey" class="diff-item">
          <NTag size="small" :type="d.status === 'added' ? 'success' : d.status === 'removed' ? 'error' : 'warning'">
            {{ d.status }}
          </NTag>
          <code>{{ d.anchorKey }}</code>
          <p v-if="d.oldText" class="diff-old">- {{ d.oldText }}</p>
          <p v-if="d.newText" class="diff-new">+ {{ d.newText }}</p>
        </div>
      </NTabPane>
    </NTabs>
  </div>
</template>

<style scoped>
.detail-page { display: flex; flex-direction: column; gap: 14px; }
.detail-head { display: flex; justify-content: space-between; align-items: flex-start; flex-wrap: wrap; gap: 10px; }
.detail-head h2 { margin: 0 0 4px; }
.detail-head p { margin: 0; font-size: 12px; color: #64748b; }
.download-link { font-size: 13px; color: #2563eb; text-decoration: none; font-weight: 500; }
.split-viewer { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.pane { max-height: 68vh; overflow-y: auto; }
.block-item, .chunk-item { padding: 10px; border: 1px solid #e2e8f0; border-radius: 8px; margin-bottom: 8px; cursor: pointer; }
.block-highlighted { border-color: #2563eb; background: #eff6ff; }
.block-meta, .chunk-head { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; margin-bottom: 6px; }
.block-text { margin: 0; font-size: 13px; line-height: 1.5; white-space: pre-wrap; }
.review-actions { margin-top: 8px; display: flex; gap: 8px; }
.chunk-search { margin-bottom: 10px; }
.kw-row { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; margin-top: 8px; }
.kw-inp { width: 120px; }
.ver-list { display: flex; flex-direction: column; gap: 8px; }
.ver-row { display: flex; justify-content: space-between; align-items: center; padding: 10px; border: 1px solid #e2e8f0; border-radius: 8px; }
.ver-meta { font-size: 12px; color: #64748b; margin-top: 4px; }
.ver-actions { display: flex; gap: 6px; }
.tag-gap { margin-left: 6px; }
.diff-btn { margin-bottom: 12px; }
.diff-item { padding: 10px; border: 1px solid #e2e8f0; border-radius: 8px; margin-bottom: 8px; }
.diff-old { color: #b91c1c; margin: 4px 0; font-size: 12px; }
.diff-new { color: #15803d; margin: 4px 0; font-size: 12px; }
@media (max-width: 900px) { .split-viewer { grid-template-columns: 1fr; } }
</style>
