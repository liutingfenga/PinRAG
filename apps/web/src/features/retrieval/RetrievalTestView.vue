<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { NAlert, NButton, NCard, NCheckbox, NInput, NInputNumber, NSelect, NTag, useMessage } from 'naive-ui';
import { postJson } from '../../api/pinrag';
import { useAuthStore } from '../../stores/auth';
import { formatLocationLabel, originLabel, reviewStatusLabel } from '../../utils/format';

interface DiagnosticsResult {
  queryTerms: string[];
  requiredTerms: string[];
  statsScope: string;
  corpusDocCount: number;
  bm25Max: number;
  candidates: Array<{
    id: string;
    documentId: string;
    displayName: string;
    versionId: string;
    text: string;
    location: Record<string, unknown>;
    evidenceOrigin: string;
    reviewStatus: string;
    bm25Raw: number;
    bm25Norm: number;
    vectorSimilarity: number;
    rerankScore: number | null;
    finalScore: number;
    termCoverage: number;
    allRequiredMatched: boolean;
    rank: number;
  }>;
  filteredOut: Array<{ id: string; displayName: string; reason: string }>;
  ambiguityCheck: { unboundedConflictCount: number; ambiguous: boolean; checkedBeyondTopK: boolean };
  gate: { status: string; reason: string; explanation: string; generationCalled: boolean; rerankCalled: boolean };
}

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const message = useMessage();
const kbId = computed(() => String(route.params.knowledgeBaseId));

const query = shallowRef('');
const mode = shallowRef<'hybrid' | 'keyword' | 'vector' | 'graph' | 'hybrid_graph'>('hybrid');
const topK = shallowRef(10);
const bm25Weight = shallowRef(0.6);
const vectorWeight = shallowRef(0.4);
const runGeneration = shallowRef(false);
const loading = shallowRef(false);
const resultA = ref<DiagnosticsResult | null>(null);
const resultB = ref<DiagnosticsResult | null>(null);

async function run(slot: 'A' | 'B') {
  if (!query.value.trim()) return;
  loading.value = true;
  try {
    const res = await postJson<{ diagnostics: DiagnosticsResult }>('/v2/retrieval-tests', {
      workspaceId: auth.activeWorkspaceId,
      knowledgeBaseIds: [kbId.value],
      question: query.value.trim(),
      runGeneration: runGeneration.value,
      policy: {
        mode: mode.value,
        topK: topK.value,
        bm25Weight: bm25Weight.value,
        vectorWeight: vectorWeight.value,
      },
    });
    if (slot === 'A') resultA.value = res.diagnostics;
    else resultB.value = res.diagnostics;
  } catch (e) {
    message.error(e instanceof Error ? e.message : '检索测试失败');
  } finally {
    loading.value = false;
  }
}

async function publishPolicy() {
  const draft = await postJson<{ id: string }>('/v2/retrieval-policies', {
    workspaceId: auth.activeWorkspaceId,
    knowledgeBaseId: kbId.value,
    name: `策略 ${new Date().toISOString().slice(0, 16)}`,
    config: {
      mode: mode.value,
      topK: topK.value,
      bm25Weight: bm25Weight.value,
      vectorWeight: vectorWeight.value,
    },
  });
  await postJson(`/v2/retrieval-policies/${draft.id}/publish`);
  message.success('检索策略修订已发布');
}
</script>

<template>
  <div class="ret-page">
    <header>
      <h2>检索测试与门控解释</h2>
      <p>包含 BM25 原始/归一化分、向量分、重排分、词项覆盖率、过滤原因与全量无截断冲突/歧义检查（ADR-001）。</p>
    </header>

    <NCard title="参数与策略草稿">
      <div class="form-grid">
        <NInput v-model:value="query" placeholder="输入测试问题（如：CS-01 在线客服首次响应时限）" class="span-2" />
        <label>检索模式
          <NSelect
            v-model:value="mode"
            :options="[
              { label: '混合（BM25+向量）', value: 'hybrid' },
              { label: '纯关键词 BM25', value: 'keyword' },
              { label: '纯向量', value: 'vector' },
              { label: '图谱关联', value: 'graph' },
              { label: '混合+图谱', value: 'hybrid_graph' },
            ]"
          />
        </label>
        <label>Top K <NInputNumber v-model:value="topK" :min="1" :max="50" /></label>
        <label>BM25 权重 <NInputNumber v-model:value="bm25Weight" :min="0" :max="1" :step="0.1" /></label>
        <label>向量权重 <NInputNumber v-model:value="vectorWeight" :min="0" :max="1" :step="0.1" /></label>
      </div>
      <div class="act-row">
        <NCheckbox v-model:checked="runGeneration">同时执行最终生成诊断</NCheckbox>
        <NButton type="primary" :loading="loading" @click="run('A')">运行测试 A</NButton>
        <NButton :loading="loading" @click="run('B')">对比运行 B</NButton>
        <NButton tertiary @click="publishPolicy">发布当前策略到知识库</NButton>
      </div>
    </NCard>

    <div class="compare-grid">
      <NCard v-for="slot in ([['A', resultA], ['B', resultB]] as const)" :key="slot[0]" :title="`结果 ${slot[0]}`" v-show="slot[1]">
        <template v-if="slot[1]">
          <NAlert
            :type="slot[1].gate.status === 'green' ? 'success' : slot[1].gate.status === 'yellow' ? 'warning' : 'error'"
            :title="`${slot[1].gate.status.toUpperCase()} / ${slot[1].gate.reason} · ${slot[1].gate.explanation}`"
          />
          <div class="stats-bar">
            <span>统计范围：{{ slot[1].statsScope }} ({{ slot[1].corpusDocCount }} 切片)</span>
            <span>全量冲突数：{{ slot[1].ambiguityCheck.unboundedConflictCount }}</span>
            <span>超出 Top-K 检查：{{ slot[1].ambiguityCheck.checkedBeyondTopK ? '是' : '否' }}</span>
            <span>最终生成调用：{{ slot[1].gate.generationCalled ? '是' : '否' }}</span>
          </div>
          <div v-for="c in slot[1].candidates" :key="c.id" class="cand-card">
            <div class="cand-top">
              <strong>#{{ c.rank }} {{ c.displayName }}</strong>
              <NTag size="tiny">{{ formatLocationLabel(c.location) }}</NTag>
              <NTag size="tiny" :type="c.reviewStatus === 'approved' ? 'success' : 'warning'">
                {{ originLabel(c.evidenceOrigin) }} · {{ reviewStatusLabel(c.reviewStatus) }}
              </NTag>
              <NButton size="tiny" text @click="router.push({ path: `/documents/${c.documentId}`, query: { versionId: c.versionId, chunkId: c.id } })">
                查看原文
              </NButton>
            </div>
            <div class="scores">
              <span>BM25: {{ c.bm25Raw.toFixed(3) }} (norm {{ c.bm25Norm.toFixed(2) }})</span>
              <span>Vector: {{ c.vectorSimilarity.toFixed(3) }}</span>
              <span>Rerank: {{ c.rerankScore !== null ? c.rerankScore.toFixed(3) : '—' }}</span>
              <span>Final: <strong>{{ c.finalScore.toFixed(3) }}</strong></span>
              <span>Coverage: {{ (c.termCoverage * 100).toFixed(0) }}%</span>
            </div>
            <p class="cand-text">{{ c.text }}</p>
          </div>
        </template>
      </NCard>
    </div>
  </div>
</template>

<style scoped>
.ret-page { display: flex; flex-direction: column; gap: 14px; }
.ret-page h2 { margin: 0 0 4px; }
.ret-page p { margin: 0; font-size: 13px; color: #64748b; }
.form-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 12px; }
.span-2 { grid-column: span 2; }
.act-row { display: flex; gap: 10px; align-items: center; margin-top: 12px; flex-wrap: wrap; }
.compare-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(360px, 1fr)); gap: 14px; }
.stats-bar { display: flex; gap: 12px; flex-wrap: wrap; font-size: 12px; color: #475569; margin: 10px 0; }
.cand-card { padding: 10px; border: 1px solid #e2e8f0; border-radius: 8px; margin-bottom: 8px; }
.cand-top { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.scores { display: flex; gap: 10px; flex-wrap: wrap; font-size: 12px; color: #475569; margin: 4px 0; }
.cand-text { margin: 0; font-size: 13px; }
</style>
