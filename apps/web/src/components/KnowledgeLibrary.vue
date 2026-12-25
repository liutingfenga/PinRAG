<script setup lang="ts">
import { computed, shallowRef, useTemplateRef } from 'vue';
import {
  AddOutline,
  CloudUploadOutline,
  DocumentTextOutline,
  RefreshOutline,
  SearchOutline,
} from '@vicons/ionicons5';
import { NIcon, NInput } from 'naive-ui';
import type { DocumentRecord } from '../types/workbench';

const props = defineProps<{
  documents: readonly DocumentRecord[];
  loading: boolean;
  uploading: boolean;
  connected: boolean;
}>();

const emit = defineEmits<{
  upload: [file: File];
  refresh: [];
}>();

const search = shallowRef('');
const isDragging = shallowRef(false);
const fileInput = useTemplateRef<HTMLInputElement>('fileInput');
const filteredDocuments = computed(() => {
  const query = search.value.trim().toLocaleLowerCase();
  return query
    ? props.documents.filter((doc) => doc.key.toLocaleLowerCase().includes(query))
    : props.documents;
});

function chooseFile(file?: File) {
  if (file) emit('upload', file);
}

function onDrop(event: DragEvent) {
  isDragging.value = false;
  chooseFile(event.dataTransfer?.files[0]);
}

function formatDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return '—';
  return new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric' }).format(date);
}

function statusLabel(status: DocumentRecord['status']) {
  return {
    active: '已索引',
    queued: '处理中',
    processing: '解析中',
    ready: '待发布',
    archived: '已归档',
    failed: '需检查',
    cancelled: '已取消',
  }[status];
}
</script>

<template>
  <section id="knowledge-library" class="library-panel">
    <div class="section-heading library-heading">
      <div>
        <div class="eyebrow"><span class="eyebrow-line"></span> KNOWLEDGE BASE</div>
        <h2>知识库</h2>
        <p>汇集业务资料，让每个回答都能回到原文。</p>
      </div>
      <button class="quiet-button" type="button" :disabled="loading" @click="emit('refresh')">
        <NIcon :size="15"><RefreshOutline /></NIcon><span>刷新</span>
      </button>
    </div>

    <div
      class="upload-zone"
      :class="{ 'upload-zone-dragging': isDragging, 'upload-zone-busy': uploading }"
      @dragenter.prevent="isDragging = true"
      @dragover.prevent="isDragging = true"
      @dragleave.prevent="isDragging = false"
      @drop.prevent="onDrop"
      @click="!uploading && fileInput?.click()"
      @keydown.enter="!uploading && fileInput?.click()"
      @keydown.space.prevent="!uploading && fileInput?.click()"
      role="button"
      tabindex="0"
      aria-label="上传知识文件"
    >
      <input
        ref="fileInput"
        class="visually-hidden"
        type="file"
        accept=".pdf,.docx,.xlsx,.md,.txt"
        :disabled="uploading"
        aria-hidden="true"
        tabindex="-1"
        @change="
          chooseFile(($event.target as HTMLInputElement).files?.[0]);
          ($event.target as HTMLInputElement).value = '';
        "
      />
      <span class="upload-icon-wrap"
        ><NIcon :size="20"><CloudUploadOutline /></NIcon
      ></span>
      <div class="upload-copy">
        <strong>{{ uploading ? '正在提交文件…' : '上传知识文件' }}</strong>
        <span>拖放到这里，或 <b>浏览文件</b></span>
      </div>
      <span class="upload-format">PDF · DOCX · XLSX · MD · TXT</span>
      <NIcon class="upload-add-icon" :size="18"><AddOutline /></NIcon>
    </div>

    <div class="library-toolbar">
      <div class="library-tabs" aria-label="知识库筛选">
        <button class="library-tab library-tab-active" type="button">
          全部资料 <span>{{ documents.length }}</span>
        </button>
        <button class="library-tab" type="button" disabled>最近更新</button>
      </div>
      <NInput v-model:value="search" class="document-search" placeholder="搜索文件" clearable>
        <template #prefix
          ><NIcon :size="15"><SearchOutline /></NIcon
        ></template>
      </NInput>
    </div>

    <div v-if="!connected && !loading" class="connection-empty">
      <span class="empty-symbol"
        ><NIcon :size="20"><DocumentTextOutline /></NIcon
      ></span>
      <div>
        <strong>工作台尚未连接到 API</strong>
        <p>先启动 NestJS 服务，再配置根目录 .env 中的 API_TOKEN。</p>
      </div>
    </div>
    <div v-else-if="loading" class="document-loading">
      <span class="loading-ring"></span>正在读取知识库…
    </div>
    <div v-else-if="filteredDocuments.length === 0" class="document-empty">
      <div class="empty-art">
        <span class="empty-page"></span><span class="empty-spark">✦</span>
      </div>
      <strong>{{ search ? '没有找到匹配的资料' : '从第一份知识开始' }}</strong>
      <p>
        {{
          search ? '试试其他关键词。' : '添加 PDF、Word、Excel 或文本文件，建立你的可溯源知识库。'
        }}
      </p>
      <button v-if="!search" class="empty-cta" type="button" @click="fileInput?.click()">
        <NIcon :size="15"><AddOutline /></NIcon> 添加第一份资料
      </button>
    </div>
    <div v-else class="document-list">
      <div class="document-list-head">
        <span>资料名称</span><span>索引状态</span><span>添加日期</span><span>类型</span>
      </div>
      <div v-for="doc in filteredDocuments" :key="doc.id" class="document-row">
        <span class="document-name-cell">
          <span class="file-glyph" :class="`file-glyph-${doc.format}`"
            ><NIcon :size="17"><DocumentTextOutline /></NIcon
          ></span>
          <span class="document-title"
            ><strong>{{ doc.key }}.{{ doc.format }}</strong
            ><small>{{ doc.error ?? doc.digest.slice(0, 12) }}</small></span
          >
        </span>
        <span
          ><span class="status-pill" :class="`status-${doc.status}`"
            ><span></span>{{ statusLabel(doc.status) }}</span
          ></span
        >
        <span class="document-date">{{ formatDate(doc.createdAt) }}</span>
        <span class="document-format">{{ doc.format.toUpperCase() }}</span>
      </div>
    </div>

    <div class="library-footnote">
      <span class="footnote-shield">✓</span> 仅在证据充足时直答，所有引用都指向当前生效版本
    </div>
  </section>
</template>
