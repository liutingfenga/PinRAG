<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue';
import { useRoute } from 'vue-router';
import { NButton, NCard, NInput, NSelect, NTabPane, NTabs, NTag, useMessage } from 'naive-ui';
import { getJson, patchJson, postJson } from '../../api/pinrag';
import { useAuthStore } from '../../stores/auth';
import { formatDateTime } from '../../utils/format';

interface LogRow {
  requestId: string;
  questionRedacted: string | null;
  status: string;
  gateStatus: string | null;
  gateReason: string | null;
  errorCode: string | null;
  generationCalled: boolean;
  durationMs: number;
  createdAt: string;
}

interface FeedbackRow {
  id: string;
  requestId: string | null;
  rating: string | null;
  comment: string | null;
  status: string;
  resolutionNote: string | null;
  createdAt: string;
}

const route = useRoute();
const auth = useAuthStore();
const message = useMessage();
const wsId = computed(() => String(route.params.workspaceId || auth.activeWorkspaceId));

const logs = ref<LogRow[]>([]);
const feedbacks = ref<FeedbackRow[]>([]);
const statusFilter = shallowRef('');
const reqFilter = shallowRef('');

async function load() {
  if (!wsId.value || wsId.value === 'default') return;
  const qs = new URLSearchParams({ workspaceId: wsId.value });
  if (statusFilter.value) qs.set('status', statusFilter.value);
  if (reqFilter.value.trim()) qs.set('requestId', reqFilter.value.trim());
  const [lRes, fRes] = await Promise.all([
    getJson<{ items: LogRow[] }>(`/v2/logs?${qs}`),
    getJson<{ items: FeedbackRow[] }>(`/v2/feedback?workspaceId=${wsId.value}`),
  ]);
  logs.value = lRes.items;
  feedbacks.value = fRes.items;
}

async function resolveFeedback(id: string, status: string) {
  await patchJson(`/v2/feedback/${id}`, { status });
  message.success('反馈状态已更新');
  await load();
}

async function exportLogs(format: 'json' | 'csv') {
  const job = await postJson<{ id: string }>('/v2/exports', {
    workspaceId: wsId.value,
    kind: 'logs',
    format,
  });
  const data = await getJson<{ content?: string; items?: unknown[] }>(`/v2/exports/${job.id}`);
  const text = format === 'csv' ? data.content ?? '' : JSON.stringify(data.items ?? [], null, 2);
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `pinrag-logs.${format}`;
  a.click();
  URL.revokeObjectURL(a.href);
}

watch([wsId, statusFilter], () => void load(), { immediate: true });
</script>

<template>
  <div class="logs-page">
    <header class="head">
      <div>
        <h2>运行日志、指标与反馈闭环</h2>
        <p>记录每次请求的 <code>requestId</code>、阶段调用、三态门控、非成功错误与脱敏摘要。</p>
      </div>
      <div class="row">
        <NButton size="small" @click="exportLogs('json')">导出 JSON</NButton>
        <NButton size="small" @click="exportLogs('csv')">导出 CSV</NButton>
      </div>
    </header>

    <NTabs type="line">
      <NTabPane name="logs" tab="请求日志">
        <div class="row mb">
          <NInput v-model:value="reqFilter" placeholder="按 requestId 筛选" class="inp" />
          <NSelect
            v-model:value="statusFilter"
            clearable
            placeholder="状态"
            class="sel"
            :options="[
              { label: 'green', value: 'green' },
              { label: 'yellow', value: 'yellow' },
              { label: 'red', value: 'red' },
              { label: 'failed', value: 'failed' },
            ]"
          />
          <NButton @click="load">查询</NButton>
        </div>
        <NCard v-for="l in logs" :key="l.requestId" size="small" class="item">
          <div class="row-between">
            <div>
              <code>{{ l.requestId.slice(0, 8) }}</code>
              <strong class="gap">{{ l.questionRedacted ?? '（脱敏）' }}</strong>
            </div>
            <div class="row">
              <NTag size="tiny" :type="l.gateStatus === 'green' ? 'success' : l.gateStatus === 'yellow' ? 'warning' : 'error'">
                {{ l.gateStatus ?? l.status }} / {{ l.gateReason ?? l.errorCode ?? '' }}
              </NTag>
              <span class="muted">{{ l.durationMs }} ms · 生成={{ l.generationCalled ? '是' : '否' }}</span>
              <span class="muted">{{ formatDateTime(l.createdAt) }}</span>
            </div>
          </div>
        </NCard>
      </NTabPane>

      <NTabPane name="feedback" tab="反馈处理">
        <NCard v-for="f in feedbacks" :key="f.id" size="small" class="item">
          <div class="row-between">
            <div>
              <NTag size="tiny" :type="f.rating === 'up' ? 'success' : 'warning'">{{ f.rating ?? 'note' }}</NTag>
              <strong class="gap">{{ f.comment ?? '无备注' }}</strong>
              <span class="muted gap">关联 {{ f.requestId?.slice(0, 8) ?? '—' }}</span>
            </div>
            <div class="row">
              <NTag size="tiny">{{ f.status }}</NTag>
              <NButton size="tiny" @click="resolveFeedback(f.id, 'in_progress')">处理中</NButton>
              <NButton size="tiny" type="success" @click="resolveFeedback(f.id, 'resolved')">已解决</NButton>
              <NButton size="tiny" tertiary @click="resolveFeedback(f.id, 'dismissed')">忽略</NButton>
            </div>
          </div>
        </NCard>
      </NTabPane>
    </NTabs>
  </div>
</template>

<style scoped>
.logs-page { display: flex; flex-direction: column; gap: 14px; }
.head { display: flex; justify-content: space-between; align-items: flex-end; flex-wrap: wrap; gap: 10px; }
.head h2 { margin: 0 0 4px; }
.head p { margin: 0; font-size: 13px; color: #64748b; }
.row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.row-between { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; }
.mb { margin-bottom: 10px; }
.inp { width: 220px; }
.sel { width: 130px; }
.item { margin-bottom: 8px; }
.gap { margin-left: 8px; }
.muted { font-size: 12px; color: #64748b; }
</style>
