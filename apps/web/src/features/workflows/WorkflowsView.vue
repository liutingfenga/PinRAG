<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { VueFlow, type Edge, type Node } from '@vue-flow/core';
import { NAlert, NButton, NCard, NInput, NSelect, NTag, useMessage } from 'naive-ui';
import { getJson, patchJson, postJson } from '../../api/pinrag';
import { useAuthStore } from '../../stores/auth';

interface WorkflowRow {
  id: string;
  name: string;
  description: string;
  revision: number;
  publishedRevisionId: string | null;
  draftGraph: {
    nodes: Array<{ id: string; type: string; label: string; position: { x: number; y: number }; config: Record<string, unknown> }>;
    edges: Array<{ id: string; source: string; target: string; condition?: string }>;
  };
}

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const message = useMessage();
const wsId = computed(() => String(route.params.workspaceId || auth.activeWorkspaceId));

const workflows = ref<WorkflowRow[]>([]);
const active = ref<WorkflowRow | null>(null);
const templates = ref<Array<{ id: string; name: string; description: string }>>([]);
const newName = shallowRef('');
const selectedTpl = shallowRef('customer-service-qa');
const debugQuestion = shallowRef('CS-01 在线客服首次响应时限');
const validationMsg = ref<{ valid: boolean; errors: string[] } | null>(null);
const runResult = ref<{
  status: string;
  outputKind: string;
  error?: string;
  nodeRuns: Array<{ nodeId: string; type: string; status: string; durationMs: number; error?: string }>;
  dispatchLedger: Array<{ dispatchId: string; nodeId: string; status: string; error?: string }>;
} | null>(null);

const flowNodes = computed<Node[]>(() =>
  (active.value?.draftGraph.nodes ?? []).map((n) => ({
    id: n.id,
    position: n.position,
    data: { label: `${n.label} (${n.type})` },
  })),
);
const flowEdges = computed<Edge[]>(() =>
  (active.value?.draftGraph.edges ?? []).map((e) => ({
    id: e.id,
    source: e.source,
    target: e.target,
    animated: true,
  })),
);

async function load() {
  if (!wsId.value || wsId.value === 'default') return;
  const [wfRes, tplRes] = await Promise.all([
    getJson<{ items: WorkflowRow[] }>(`/v2/workflows?workspaceId=${wsId.value}`),
    getJson<{ items: typeof templates.value }>('/v2/workflow-templates'),
  ]);
  workflows.value = wfRes.items;
  templates.value = tplRes.items;
  const requested = typeof route.params.workflowId === 'string' ? route.params.workflowId : '';
  active.value = workflows.value.find((w) => w.id === requested) ?? workflows.value[0] ?? null;
}

async function createFromTemplate() {
  if (!newName.value.trim()) return;
  const wf = await postJson<WorkflowRow>('/v2/workflows', {
    workspaceId: wsId.value,
    name: newName.value.trim(),
    templateId: selectedTpl.value,
  });
  newName.value = '';
  message.success('工作流已创建');
  await load();
  void router.push(`/workspaces/${wsId.value}/workflows/${wf.id}`);
}

async function validateDraft() {
  if (!active.value) return;
  validationMsg.value = await postJson(`/v2/workflows/${active.value.id}/validate`, {
    graph: active.value.draftGraph,
  });
}

async function saveDraft() {
  if (!active.value) return;
  await patchJson(`/v2/workflows/${active.value.id}`, { draftGraph: active.value.draftGraph });
  message.success('草稿已保存');
}

async function publish() {
  if (!active.value) return;
  await postJson(`/v2/workflows/${active.value.id}/publish`);
  message.success('工作流已发布为不可变修订');
  await load();
}

async function debugRun() {
  if (!active.value) return;
  runResult.value = await postJson(`/v2/workflows/${active.value.id}/runs`, {
    input: { question: debugQuestion.value },
    useDraft: true,
  });
}

watch(wsId, () => void load(), { immediate: true });
watch(
  () => route.params.workflowId,
  (id) => {
    if (typeof id === 'string') {
      active.value = workflows.value.find((w) => w.id === id) ?? active.value;
    }
  },
);
</script>

<template>
  <div class="wf-page">
    <header class="wf-head">
      <div>
        <h2>可视化工作流（Vue Flow）</h2>
        <p>强类型节点连线、禁止绕过证据门控（<code>qa_output</code> 仅接受 <code>evidence_gate</code>）、副作用台账与不确定态保护。</p>
      </div>
      <div class="row">
        <NInput v-model:value="newName" placeholder="新建工作流名称" class="inp" />
        <NSelect
          v-model:value="selectedTpl"
          class="sel"
          :options="templates.map((t) => ({ label: t.name, value: t.id }))"
        />
        <NButton type="primary" @click="createFromTemplate">从模板创建</NButton>
      </div>
    </header>

    <div class="wf-layout">
      <aside class="wf-list">
        <div
          v-for="wf in workflows"
          :key="wf.id"
          class="wf-item"
          :class="{ 'wf-active': active?.id === wf.id }"
          @click="router.push(`/workspaces/${wsId}/workflows/${wf.id}`); active = wf"
        >
          <strong>{{ wf.name }}</strong>
          <small>r{{ wf.revision }} {{ wf.publishedRevisionId ? '· 已发布' : '· 草稿' }}</small>
        </div>
      </aside>

      <section class="wf-main">
        <div v-if="active" class="wf-toolbar">
          <NButton size="small" @click="validateDraft">校验 DAG 与门控</NButton>
          <NButton size="small" @click="saveDraft">保存草稿</NButton>
          <NButton size="small" type="primary" @click="publish">发布修订</NButton>
          <NInput v-model:value="debugQuestion" size="small" placeholder="调试问题" class="dbg-inp" />
          <NButton size="small" type="success" @click="debugRun">运行调试</NButton>
        </div>

        <NAlert
          v-if="validationMsg"
          :type="validationMsg.valid ? 'success' : 'error'"
          :title="validationMsg.valid ? '图结构与证据门控校验通过' : `校验失败：${validationMsg.errors.join(', ')}`"
        />

        <div class="flow-canvas" aria-label="工作流画布">
          <VueFlow :nodes="flowNodes" :edges="flowEdges" fit-view-on-init />
        </div>

        <NCard v-if="runResult" size="small" title="调试运行结果">
          <div class="row">
            <NTag :type="runResult.status === 'succeeded' ? 'success' : runResult.status === 'uncertain' ? 'warning' : 'error'">
              状态：{{ runResult.status }}
            </NTag>
            <NTag type="info">输出类型：{{ runResult.outputKind }}</NTag>
          </div>
          <div v-for="nr in runResult.nodeRuns" :key="nr.nodeId" class="nr-row">
            <code>{{ nr.nodeId }} ({{ nr.type }})</code>
            <NTag size="tiny">{{ nr.status }}</NTag>
            <span>{{ nr.durationMs }} ms</span>
            <span v-if="nr.error" class="err">{{ nr.error }}</span>
          </div>
          <div v-if="runResult.dispatchLedger?.length" class="ledger-box">
            <strong>副作用台账（dispatch_ledger）</strong>
            <div v-for="d in runResult.dispatchLedger" :key="d.dispatchId" class="nr-row">
              <code>{{ d.dispatchId.slice(0, 8) }}</code>
              <NTag size="tiny" :type="d.status === 'uncertain' ? 'warning' : 'success'">{{ d.status }}</NTag>
              <span>{{ d.error ?? '已记录' }}</span>
            </div>
          </div>
        </NCard>
      </section>
    </div>
  </div>
</template>

<style scoped>
.wf-page { display: flex; flex-direction: column; gap: 12px; }
.wf-head { display: flex; justify-content: space-between; align-items: flex-end; flex-wrap: wrap; gap: 10px; }
.wf-head h2 { margin: 0 0 4px; }
.wf-head p { margin: 0; font-size: 13px; color: #64748b; }
.row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.inp { width: 180px; }
.sel { width: 200px; }
.wf-layout { display: grid; grid-template-columns: 220px 1fr; gap: 14px; }
.wf-list { display: flex; flex-direction: column; gap: 8px; }
.wf-item { padding: 10px; border: 1px solid #e2e8f0; border-radius: 8px; cursor: pointer; display: flex; flex-direction: column; }
.wf-active { border-color: #2563eb; background: #eff6ff; }
.wf-main { display: flex; flex-direction: column; gap: 10px; }
.wf-toolbar { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.dbg-inp { width: 240px; }
.flow-canvas { height: 420px; border: 1px solid #e2e8f0; border-radius: 10px; background: #ffffff; }
.nr-row { display: flex; gap: 8px; align-items: center; font-size: 12px; padding: 4px 0; }
.ledger-box { margin-top: 8px; padding-top: 8px; border-top: 1px solid #e2e8f0; }
.err { color: #dc2626; }
@media (max-width: 900px) { .wf-layout { grid-template-columns: 1fr; } }
</style>
