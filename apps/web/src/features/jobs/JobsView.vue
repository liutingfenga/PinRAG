<script setup lang="ts">
import { computed, onUnmounted, ref, shallowRef, watch } from 'vue';
import { useRoute } from 'vue-router';
import { NButton, NCard, NProgress, NSelect, NTag, useMessage } from 'naive-ui';
import { getJson, postJson, subscribeSse } from '../../api/pinrag';
import { useAuthStore } from '../../stores/auth';
import { formatDateTime, jobErrorGuidance } from '../../utils/format';

interface JobRow {
  id: string;
  type: string;
  status: string;
  stage: string;
  progressCurrent: number;
  progressTotal: number;
  errorMessage: string | null;
  createdAt: string;
}

const route = useRoute();
const auth = useAuthStore();
const message = useMessage();
const wsId = computed(() => String(route.params.workspaceId || auth.activeWorkspaceId));

const jobs = ref<JobRow[]>([]);
const statusFilter = shallowRef<string>('');
const selectedJob = ref<(JobRow & { events?: Array<{ seq: number; stage: string; message: string; createdAt: string }> }) | null>(null);
let unsubscribe: (() => void) | null = null;

async function load() {
  if (!wsId.value || wsId.value === 'default') return;
  const qs = new URLSearchParams({ workspaceId: wsId.value });
  if (statusFilter.value) qs.set('status', statusFilter.value);
  const res = await getJson<{ items: JobRow[] }>(`/v2/jobs?${qs}`);
  jobs.value = res.items;
}

async function openJob(job: JobRow) {
  unsubscribe?.();
  selectedJob.value = await getJson(`/v2/jobs/${job.id}`);
  unsubscribe = subscribeSse(`/v2/jobs/${job.id}/events`, (_event, data) => {
    if (!selectedJob.value || selectedJob.value.id !== job.id) return;
    selectedJob.value.stage = String(data.stage ?? selectedJob.value.stage);
    selectedJob.value.progressCurrent = Number(data.progressCurrent ?? selectedJob.value.progressCurrent);
    selectedJob.value.progressTotal = Number(data.progressTotal ?? selectedJob.value.progressTotal);
    if (data.status) selectedJob.value.status = String(data.status);
    if (data.message) {
      selectedJob.value.events = [
        ...(selectedJob.value.events ?? []),
        {
          seq: Number(data.seq ?? 0),
          stage: String(data.stage ?? ''),
          message: String(data.message),
          createdAt: String(data.createdAt ?? new Date().toISOString()),
        },
      ];
    }
  });
}

async function retry(id: string) {
  await postJson(`/v2/jobs/${id}/retry`);
  message.success('已重新入队');
  await load();
}

async function cancel(id: string) {
  await postJson(`/v2/jobs/${id}/cancel`);
  message.success('已请求取消');
  await load();
}

function pct(j: JobRow) {
  return j.progressTotal > 0 ? Math.min(100, Math.round((j.progressCurrent / j.progressTotal) * 100)) : 0;
}

watch([wsId, statusFilter], () => void load(), { immediate: true });
onUnmounted(() => unsubscribe?.());
</script>

<template>
  <div class="jobs-page">
    <div class="jobs-head">
      <div>
        <h2>任务中心</h2>
        <p>真实 pg-boss 队列与单连接 LISTEN/NOTIFY SSE 事件流（支持断线 lastSeq 续传）。</p>
      </div>
      <div class="jobs-actions">
        <NSelect
          v-model:value="statusFilter"
          class="sel-sm"
          clearable
          placeholder="全部状态"
          :options="[
            { label: 'queued', value: 'queued' },
            { label: 'running', value: 'running' },
            { label: 'succeeded', value: 'succeeded' },
            { label: 'failed', value: 'failed' },
            { label: 'cancelled', value: 'cancelled' },
          ]"
        />
        <NButton @click="load">刷新</NButton>
      </div>
    </div>

    <div class="jobs-grid">
      <div class="job-list">
        <div v-for="j in jobs" :key="j.id" class="job-card" @click="openJob(j)">
          <div class="job-top">
            <strong>{{ j.type }}</strong>
            <NTag size="small" :type="j.status === 'succeeded' ? 'success' : j.status === 'failed' ? 'error' : 'info'">
              {{ j.status }}
            </NTag>
          </div>
          <p class="job-meta">阶段：{{ j.stage }} · {{ formatDateTime(j.createdAt) }}</p>
          <NProgress v-if="j.progressTotal > 0" type="line" :percentage="pct(j)" />
          <p v-if="j.errorMessage" class="err">{{ jobErrorGuidance(j.errorMessage) }}</p>
          <div class="job-btns">
            <NButton v-if="j.status === 'failed' || j.status === 'cancelled'" size="tiny" @click.stop="retry(j.id)">重试</NButton>
            <NButton v-if="j.status === 'queued' || j.status === 'running'" size="tiny" type="error" @click.stop="cancel(j.id)">取消</NButton>
          </div>
        </div>
      </div>

      <NCard v-if="selectedJob" :title="`任务事件 · ${selectedJob.id.slice(0, 8)}`" size="small">
        <div v-for="ev in selectedJob.events ?? []" :key="ev.seq" class="ev-row">
          <NTag size="tiny">#{{ ev.seq }} {{ ev.stage }}</NTag>
          <span>{{ ev.message }}</span>
        </div>
      </NCard>
    </div>
  </div>
</template>

<style scoped>
.jobs-page { display: flex; flex-direction: column; gap: 14px; }
.jobs-head { display: flex; justify-content: space-between; align-items: flex-end; flex-wrap: wrap; gap: 10px; }
.jobs-head h2 { margin: 0 0 4px; }
.jobs-head p { margin: 0; font-size: 13px; color: #64748b; }
.jobs-actions { display: flex; gap: 8px; }
.sel-sm { width: 140px; }
.jobs-grid { display: grid; grid-template-columns: 1.2fr 1fr; gap: 14px; }
.job-list { display: flex; flex-direction: column; gap: 10px; }
.job-card { padding: 12px; border: 1px solid #e2e8f0; border-radius: 10px; background: #fff; cursor: pointer; }
.job-top { display: flex; justify-content: space-between; align-items: center; }
.job-meta { font-size: 12px; color: #64748b; margin: 4px 0; }
.job-btns { display: flex; gap: 6px; margin-top: 8px; }
.ev-row { display: flex; gap: 8px; padding: 6px 0; border-bottom: 1px solid #f1f5f9; font-size: 12px; align-items: center; }
.err { color: #dc2626; font-size: 12px; margin: 4px 0; }
@media (max-width: 900px) { .jobs-grid { grid-template-columns: 1fr; } }
</style>
