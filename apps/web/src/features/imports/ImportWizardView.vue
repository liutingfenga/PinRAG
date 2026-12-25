<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { NAlert, NButton, NCard, NCheckbox, NInputNumber, NSelect, NTag, useMessage } from 'naive-ui';
import { apiRequest, postJson, uploadDocumentV2 } from '../../api/pinrag';
import { jobErrorGuidance } from '../../utils/format';

interface QueuedFile {
  id: string;
  file: File;
  displayName: string;
  status: 'pending' | 'uploading' | 'done' | 'failed';
  error?: string;
  jobId?: string;
}

const route = useRoute();
const router = useRouter();
const message = useMessage();
const kbId = computed(() => String(route.params.knowledgeBaseId));

const queue = ref<QueuedFile[]>([]);
const headerRows = shallowRef(1);
const chunkStrategy = shallowRef<'structural' | 'fixed' | 'recursive'>('structural');
const chunkSize = shallowRef(800);
const chunkOverlap = shallowRef(120);
const enableOcr = shallowRef(false);
const enableVision = shallowRef(false);
const autoPublish = shallowRef(true);
const busy = shallowRef(false);
const previewResult = ref<Array<{ displayName: string; complete: boolean; chunkCount?: number; warnings?: string[]; error?: string }>>([]);

function onPickFiles(event: Event) {
  const input = event.target as HTMLInputElement;
  const list = [...(input.files ?? [])];
  for (const file of list) {
    queue.value.push({
      id: crypto.randomUUID(),
      file,
      displayName: file.name.normalize('NFC'),
      status: 'pending',
    });
  }
  input.value = '';
}

function removeFile(id: string) {
  queue.value = queue.value.filter((item) => item.id !== id);
}

async function runPreview() {
  if (!queue.value.length) return;
  busy.value = true;
  try {
    const batch = await postJson<{ id: string }>('/v2/imports', { knowledgeBaseId: kbId.value });
    const form = new FormData();
    for (const q of queue.value) form.append('files', q.file);
    await apiRequest(`/v2/imports/${batch.id}/files`, { method: 'POST', body: form });
    const res = await postJson<{ previews: typeof previewResult.value }>(`/v2/imports/${batch.id}/preview`, {
      headerRows: headerRows.value,
      chunkStrategy: chunkStrategy.value,
      chunkSize: chunkSize.value,
      chunkOverlap: chunkOverlap.value,
      enableOcr: enableOcr.value,
      enableVision: enableVision.value,
      autoPublish: autoPublish.value,
    });
    previewResult.value = res.previews;
    message.success('预解析完成（未修改生效版本）');
  } catch (e) {
    message.error(e instanceof Error ? e.message : '预解析失败');
  } finally {
    busy.value = false;
  }
}

async function commitUpload() {
  if (!queue.value.length) return;
  busy.value = true;
  try {
    for (const item of queue.value) {
      if (item.status === 'done') continue;
      item.status = 'uploading';
      item.error = undefined;
      try {
        const res = await uploadDocumentV2(kbId.value, item.file, {
          displayName: item.displayName,
          headerRows: headerRows.value,
          chunkStrategy: chunkStrategy.value,
          chunkSize: chunkSize.value,
          chunkOverlap: chunkOverlap.value,
          enableOcr: enableOcr.value,
          enableVision: enableVision.value,
          autoPublish: autoPublish.value,
        });
        item.status = 'done';
        item.jobId = res.jobId;
      } catch (e) {
        item.status = 'failed';
        item.error = jobErrorGuidance(e instanceof Error ? e.message : 'UPLOAD_FAILED');
      }
    }
    message.success('批次处理完成，可前往任务中心查看实时进度');
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="import-page">
    <header class="page-head">
      <h2>批量导入向导</h2>
      <p>支持长中文名、Emoji、Excel 1—8 行合并表头（修复旧版表头缺失）、预解析预览与暂存孤儿清理。</p>
    </header>

    <NCard title="1. 选择文件（支持多选，单文件上限 5 MB）">
      <input type="file" multiple accept=".pdf,.docx,.xlsx,.md,.txt,.png,.jpg,.jpeg" @change="onPickFiles" />
      <div class="file-list">
        <div v-for="item in queue" :key="item.id" class="file-row">
          <div>
            <strong>{{ item.displayName }}</strong>
            <small class="muted"> · {{ (item.file.size / 1024).toFixed(1) }} KB</small>
            <p v-if="item.error" class="err-text">{{ item.error }}</p>
          </div>
          <div class="row-actions">
            <NTag size="small" :type="item.status === 'done' ? 'success' : item.status === 'failed' ? 'error' : 'default'">
              {{ item.status }}
            </NTag>
            <NButton size="tiny" @click="removeFile(item.id)">移除</NButton>
          </div>
        </div>
      </div>
    </NCard>

    <NCard title="2. 解析与切片参数">
      <div class="params-grid">
        <label>
          Excel 表头行数（1—8，如 support-v2.xlsx 需填 2）
          <NInputNumber v-model:value="headerRows" :min="1" :max="8" />
        </label>
        <label>
          切片策略
          <NSelect
            v-model:value="chunkStrategy"
            :options="[
              { label: '按文档结构（默认）', value: 'structural' },
              { label: '固定长度 + 重叠', value: 'fixed' },
              { label: '递归分隔符', value: 'recursive' },
            ]"
          />
        </label>
        <label>切片大小 <NInputNumber v-model:value="chunkSize" :min="100" :max="4000" /></label>
        <label>重叠大小 <NInputNumber v-model:value="chunkOverlap" :min="0" :max="1000" /></label>
      </div>
      <div class="checks-row">
        <NCheckbox v-model:checked="enableOcr">启用 OCR（需 Full Profile 解析服务）</NCheckbox>
        <NCheckbox v-model:checked="enableVision">启用视觉模型图表描述（未复核禁标绿）</NCheckbox>
        <NCheckbox v-model:checked="autoPublish">处理成功后自动发布</NCheckbox>
      </div>
      <div class="btn-row">
        <NButton :loading="busy" :disabled="!queue.length" @click="runPreview">预解析预览</NButton>
        <NButton type="primary" :loading="busy" :disabled="!queue.length" @click="commitUpload">正式提交入队</NButton>
        <NButton @click="router.push(`/knowledge-bases/${kbId}/documents`)">返回文档列表</NButton>
      </div>
    </NCard>

    <NCard v-if="previewResult.length" title="3. 预解析结果">
      <div v-for="p in previewResult" :key="p.displayName" class="preview-item">
        <strong>{{ p.displayName }}</strong>
        <NTag size="small" :type="p.complete ? 'success' : 'warning'" class="tag-gap">
          {{ p.complete ? `完整 (${p.chunkCount} 切片)` : '需关注' }}
        </NTag>
        <NAlert v-if="p.error" type="error" :title="jobErrorGuidance(p.error)" />
        <p v-for="w in p.warnings ?? []" :key="w" class="warn-text">{{ w }}</p>
      </div>
    </NCard>
  </div>
</template>

<style scoped>
.import-page { display: flex; flex-direction: column; gap: 14px; }
.page-head h2 { margin: 0 0 4px; }
.page-head p { margin: 0; color: #64748b; font-size: 13px; }
.file-list { display: flex; flex-direction: column; gap: 8px; margin-top: 12px; }
.file-row { display: flex; justify-content: space-between; align-items: center; padding: 8px 10px; border: 1px solid #e2e8f0; border-radius: 8px; }
.row-actions { display: flex; gap: 8px; align-items: center; }
.params-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; }
.checks-row { display: flex; gap: 16px; flex-wrap: wrap; margin: 14px 0; }
.btn-row { display: flex; gap: 8px; flex-wrap: wrap; }
.err-text { color: #dc2626; font-size: 12px; margin: 2px 0 0; }
.warn-text { color: #b45309; font-size: 12px; margin: 4px 0; }
.muted { color: #64748b; }
.tag-gap { margin-left: 8px; }
.preview-item { padding: 8px 0; border-bottom: 1px solid #f1f5f9; }
</style>
