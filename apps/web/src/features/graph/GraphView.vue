<script setup lang="ts">
import { computed, onUnmounted, ref, shallowRef, useTemplateRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { NButton, NCard, NInput, NTag, useMessage } from 'naive-ui';
import Graph from 'graphology';
import Sigma from 'sigma';
import { getJson, patchJson, postJson } from '../../api/pinrag';

interface GraphNode {
  id: string;
  name: string;
  entityType: string;
  description: string;
  activeSupportCount: number;
}
interface GraphEdge {
  id: string;
  sourceId: string;
  targetId: string;
  relationType: string;
  reviewStatus: string;
}

const route = useRoute();
const router = useRouter();
const message = useMessage();
const kbId = computed(() => String(route.params.knowledgeBaseId));

const containerRef = useTemplateRef<HTMLDivElement>('containerRef');
const search = shallowRef('');
const graphRevision = shallowRef(0);
const buildStatus = shallowRef('not_enabled');
const nodes = ref<GraphNode[]>([]);
const edges = ref<GraphEdge[]>([]);
const selectedEntity = ref<{
  id: string;
  name: string;
  entityType: string;
  description: string;
  supports: Array<{ id: string; documentId: string; versionId: string; chunkId: string; evidenceSnippet: string; verifiedVerbatim: boolean; reviewStatus: string }>;
} | null>(null);
let sigmaInstance: Sigma | null = null;

function renderGraph() {
  if (!containerRef.value) return;
  sigmaInstance?.kill();
  const g = new Graph();
  const count = Math.max(nodes.value.length, 1);
  nodes.value.forEach((n, i) => {
    const angle = (2 * Math.PI * i) / count;
    g.addNode(n.id, {
      label: n.name,
      x: Math.cos(angle) * 10,
      y: Math.sin(angle) * 10,
      size: Math.min(18, 6 + n.activeSupportCount * 2),
      color: '#3769f5',
    });
  });
  edges.value.forEach((e) => {
    if (g.hasNode(e.sourceId) && g.hasNode(e.targetId)) {
      g.addEdgeWithKey(e.id, e.sourceId, e.targetId, {
        label: e.relationType,
        color: e.reviewStatus === 'approved' ? '#16a34a' : '#d97706',
      });
    }
  });
  sigmaInstance = new Sigma(g, containerRef.value);
  sigmaInstance.on('clickNode', ({ node }) => {
    void loadEntity(node);
  });
}

async function loadGraph() {
  try {
    const qs = new URLSearchParams();
    if (search.value.trim()) qs.set('search', search.value.trim());
    const res = await getJson<{ graphRevision: number; buildStatus: string; nodes: GraphNode[]; edges: GraphEdge[] }>(
      `/v2/knowledge-bases/${kbId.value}/graph?${qs}`,
    );
    graphRevision.value = res.graphRevision;
    buildStatus.value = res.buildStatus;
    nodes.value = res.nodes;
    edges.value = res.edges;
    renderGraph();
  } catch (e) {
    message.error(e instanceof Error ? e.message : '读取图谱失败');
  }
}

async function loadEntity(id: string) {
  selectedEntity.value = await getJson(`/v2/entities/${id}`);
}

async function rebuild() {
  const res = await postJson<{ queued: number }>(`/v2/knowledge-bases/${kbId.value}/graph/rebuild`);
  message.success(`已入队 ${res.queued} 个版本的图谱构建（不阻塞基础问答发布）`);
}

async function approveRelation(id: string) {
  await patchJson(`/v2/relations/${id}`, { reviewStatus: 'approved' });
  message.success('关系已人工复核通过');
  await loadGraph();
}

watch([kbId, search], () => void loadGraph(), { immediate: true });
onUnmounted(() => sigmaInstance?.kill());
</script>

<template>
  <div class="graph-page">
    <header class="g-head">
      <div>
        <h2>实体知识图谱（Sigma.js）</h2>
        <p>图谱修订 r{{ graphRevision }} · 构建状态：<NTag size="small">{{ buildStatus }}</NTag>（独立于文档基础发布）</p>
      </div>
      <div class="g-actions">
        <NInput v-model:value="search" placeholder="搜索实体" clearable class="g-search" />
        <NButton @click="rebuild">异步重建图谱</NButton>
      </div>
    </header>

    <div class="g-layout">
      <div ref="containerRef" class="sigma-canvas" aria-label="知识图谱画布"></div>
      <NCard title="实体与证据支持" size="small" class="g-side">
        <template v-if="selectedEntity">
          <h3>{{ selectedEntity.name }} <NTag size="tiny">{{ selectedEntity.entityType }}</NTag></h3>
          <p>{{ selectedEntity.description }}</p>
          <div v-for="s in selectedEntity.supports" :key="s.id" class="sup-item">
            <NTag size="tiny" :type="s.verifiedVerbatim ? 'success' : 'warning'">
              {{ s.verifiedVerbatim ? '原文逐字验证' : '待审校' }}
            </NTag>
            <p class="sup-text">{{ s.evidenceSnippet }}</p>
            <NButton size="tiny" text @click="router.push({ path: `/documents/${s.documentId}`, query: { versionId: s.versionId, chunkId: s.chunkId } })">
              跳转证据位置
            </NButton>
          </div>
        </template>
        <div v-else>
          <p class="muted">点击画布节点查看当前生效版本的证据支持。</p>
          <div v-for="e in edges" :key="e.id" class="edge-row">
            <span>{{ e.relationType }}</span>
            <NTag size="tiny" :type="e.reviewStatus === 'approved' ? 'success' : 'warning'">{{ e.reviewStatus }}</NTag>
            <NButton v-if="e.reviewStatus === 'unreviewed'" size="tiny" @click="approveRelation(e.id)">通过</NButton>
          </div>
        </div>
      </NCard>
    </div>
  </div>
</template>

<style scoped>
.graph-page { display: flex; flex-direction: column; gap: 14px; }
.g-head { display: flex; justify-content: space-between; align-items: flex-end; flex-wrap: wrap; gap: 10px; }
.g-head h2 { margin: 0 0 4px; }
.g-head p { margin: 0; font-size: 13px; color: #64748b; }
.g-actions { display: flex; gap: 8px; }
.g-search { width: 200px; }
.g-layout { display: grid; grid-template-columns: 1fr 320px; gap: 14px; }
.sigma-canvas { height: 62vh; border: 1px solid #e2e8f0; border-radius: 10px; background: #ffffff; }
.g-side { max-height: 62vh; overflow-y: auto; }
.sup-item { padding: 8px; border: 1px solid #e2e8f0; border-radius: 6px; margin-bottom: 8px; }
.sup-text { font-size: 12px; margin: 4px 0; }
.edge-row { display: flex; gap: 6px; align-items: center; padding: 6px 0; border-bottom: 1px solid #f1f5f9; font-size: 12px; }
.muted { color: #64748b; font-size: 13px; }
@media (max-width: 900px) { .g-layout { grid-template-columns: 1fr; } }
</style>
