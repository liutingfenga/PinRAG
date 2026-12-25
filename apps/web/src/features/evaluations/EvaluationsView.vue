<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue';
import { useRoute } from 'vue-router';
import { NAlert, NButton, NCard, NCheckbox, NInput, NSelect, NTag, useMessage } from 'naive-ui';
import { getJson, postJson } from '../../api/pinrag';
import { useAuthStore } from '../../stores/auth';
import { formatRatio } from '../../utils/format';

interface EvalSet {
  id: string;
  name: string;
  isDemoSet: boolean;
  currentRevision: number;
  caseCount: number;
}

interface EvalRun {
  id: string;
  status: string;
  invalidationReasons: string[];
  metrics: {
    overallPassRate: { numerator: number; denominator: number; ratio: number | null };
    greenPrecision: { numerator: number; denominator: number; ratio: number | null };
    greenCoverage: { numerator: number; denominator: number; ratio: number | null };
    outOfScopeRefusalRate: { numerator: number; denominator: number; ratio: number | null };
    locationAccuracy: { numerator: number; denominator: number; ratio: number | null };
    versionErrors: number;
    confusionMatrix: Record<string, Record<string, number>>;
    isDemoSet: boolean;
  } | null;
}

const route = useRoute();
const auth = useAuthStore();
const message = useMessage();
const wsId = computed(() => String(route.params.workspaceId || auth.activeWorkspaceId));

const sets = ref<EvalSet[]>([]);
const selectedSetId = shallowRef('');
const newSetName = shallowRef('');
const newSetDemo = shallowRef(false);
const runs = ref<EvalRun[]>([]);
const newCaseQ = shallowRef('');
const newCaseStatus = shallowRef<'green' | 'yellow' | 'red'>('green');
const compareA = shallowRef('');
const compareB = shallowRef('');
const compareResult = ref<{ comparable: boolean; nonComparableReasons: string[]; passRateDelta: number | null } | null>(null);

async function loadSets() {
  if (!wsId.value || wsId.value === 'default') return;
  const res = await getJson<{ items: EvalSet[] }>(`/v2/evaluation-sets?workspaceId=${wsId.value}`);
  sets.value = res.items;
  if (!selectedSetId.value && res.items[0]) selectedSetId.value = res.items[0].id;
}

async function loadSetDetail() {
  if (!selectedSetId.value) return;
  const res = await getJson<{ runs: EvalRun[] }>(`/v2/evaluation-sets/${selectedSetId.value}`);
  runs.value = res.runs;
}

async function createSet() {
  if (!newSetName.value.trim()) return;
  const s = await postJson<EvalSet>('/v2/evaluation-sets', {
    workspaceId: wsId.value,
    name: newSetName.value.trim(),
    isDemoSet: newSetDemo.value,
  });
  newSetName.value = '';
  message.success('评测集已创建');
  await loadSets();
  selectedSetId.value = s.id;
}

async function addCase() {
  if (!selectedSetId.value || !newCaseQ.value.trim()) return;
  await postJson(`/v2/evaluation-sets/${selectedSetId.value}/cases`, {
    question: newCaseQ.value.trim(),
    expectedStatus: newCaseStatus.value,
  });
  newCaseQ.value = '';
  message.success('题目已添加');
  await loadSets();
}

async function startRun() {
  if (!selectedSetId.value) return;
  await postJson('/v2/evaluation-runs', { setId: selectedSetId.value });
  message.success('异步评测任务已启动（含全量快照：注释/元数据/图谱/ACL）');
  setTimeout(() => void loadSetDetail(), 1500);
}

async function runCompare() {
  if (!compareA.value || !compareB.value) return;
  compareResult.value = await postJson('/v2/evaluation-runs/compare', {
    baselineId: compareA.value,
    candidateId: compareB.value,
  });
}

watch(wsId, () => void loadSets(), { immediate: true });
watch(selectedSetId, () => void loadSetDetail());
</script>

<template>
  <div class="eval-page">
    <header>
      <h2>质量评测中心</h2>
      <p>通用题集、全量不可变快照（语料/索引/模型/策略/注释/元数据/图谱/ACL）与比例分子分母统计。</p>
    </header>

    <NCard title="新建评测集" size="small">
      <div class="row">
        <NInput v-model:value="newSetName" placeholder="评测集名称" class="inp" />
        <NCheckbox v-model:checked="newSetDemo">标记为样例演示集</NCheckbox>
        <NButton type="primary" @click="createSet">创建</NButton>
      </div>
    </NCard>

    <div class="row">
      <NSelect
        v-model:value="selectedSetId"
        placeholder="选择评测集"
        class="sel"
        :options="sets.map((s) => ({ label: `${s.name} (${s.caseCount} 题${s.isDemoSet ? ' · 演示集' : ''})`, value: s.id }))"
      />
      <NButton type="primary" :disabled="!selectedSetId" @click="startRun">启动评测运行</NButton>
      <NButton :disabled="!selectedSetId" @click="loadSetDetail">刷新运行</NButton>
    </div>

    <NCard v-if="selectedSetId" title="快速添加题目" size="small">
      <div class="row">
        <NInput v-model:value="newCaseQ" placeholder="问题" class="inp-lg" />
        <NSelect
          v-model:value="newCaseStatus"
          class="sel-xs"
          :options="[
            { label: 'green', value: 'green' },
            { label: 'yellow', value: 'yellow' },
            { label: 'red', value: 'red' },
          ]"
        />
        <NButton @click="addCase">添加</NButton>
      </div>
    </NCard>

    <NCard v-if="runs.length >= 2" title="运行对比（自动检测 ACL / 范围不可比）" size="small">
      <div class="row">
        <NSelect v-model:value="compareA" placeholder="基线运行" class="sel" :options="runs.map((r) => ({ label: r.id.slice(0, 8), value: r.id }))" />
        <NSelect v-model:value="compareB" placeholder="候选运行" class="sel" :options="runs.map((r) => ({ label: r.id.slice(0, 8), value: r.id }))" />
        <NButton @click="runCompare">对比</NButton>
      </div>
      <NAlert
        v-if="compareResult"
        class="mt"
        :type="compareResult.comparable ? 'info' : 'warning'"
        :title="compareResult.comparable ? `可比 · 通过率变化: ${compareResult.passRateDelta ?? '—'}` : `不可直接比较：${compareResult.nonComparableReasons.join(', ')}`"
      />
    </NCard>

    <div class="run-list">
      <NCard v-for="r in runs" :key="r.id" :title="`运行 ${r.id.slice(0, 8)}`" size="small">
        <template #header-extra>
          <NTag :type="r.status === 'completed' ? 'success' : r.status === 'invalidated' ? 'warning' : 'default'">
            {{ r.status }}
          </NTag>
        </template>
        <NAlert v-if="r.invalidationReasons?.length" type="warning" :title="`快照失效：${r.invalidationReasons.join(', ')}`" />
        <div v-if="r.metrics" class="metric-grid">
          <span>总体通过率：<strong>{{ formatRatio(r.metrics.overallPassRate) }}</strong></span>
          <span>绿标精确率：<strong>{{ formatRatio(r.metrics.greenPrecision) }}</strong></span>
          <span>绿标覆盖率：<strong>{{ formatRatio(r.metrics.greenCoverage) }}</strong></span>
          <span>库外拒答率：<strong>{{ formatRatio(r.metrics.outOfScopeRefusalRate) }}</strong></span>
          <span>定位准确率：<strong>{{ formatRatio(r.metrics.locationAccuracy) }}</strong></span>
          <span>版本错误：<strong>{{ r.metrics.versionErrors }}</strong></span>
        </div>
      </NCard>
    </div>
  </div>
</template>

<style scoped>
.eval-page { display: flex; flex-direction: column; gap: 14px; }
.eval-page h2 { margin: 0 0 4px; }
.eval-page p { margin: 0; font-size: 13px; color: #64748b; }
.row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.inp { width: 220px; }
.inp-lg { flex: 1; min-width: 240px; }
.sel { width: 260px; }
.sel-xs { width: 110px; }
.mt { margin-top: 10px; }
.run-list { display: flex; flex-direction: column; gap: 10px; }
.metric-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 8px; font-size: 13px; margin-top: 8px; }
</style>
