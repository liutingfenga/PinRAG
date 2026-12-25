import { computed, onMounted, onUnmounted, readonly, shallowRef } from 'vue';
import {
  getDocuments,
  getHealth,
  uploadDocumentV2,
} from '../api/pinrag';
import type { ApiHealth, DocumentRecord } from '../types/workbench';

export function useWorkbench() {
  const documents = shallowRef<DocumentRecord[]>([]);
  const health = shallowRef<ApiHealth | null>(null);
  const documentsLoading = shallowRef(true);
  const uploadPending = shallowRef(false);
  const apiError = shallowRef<string | null>(null);
  const pendingCount = computed(
    () => documents.value.filter((item) => item.status === 'queued').length,
  );
  const activeCount = computed(
    () => documents.value.filter((item) => item.status === 'active').length,
  );

  async function refreshDocuments() {
    try {
      documents.value = await getDocuments();
      apiError.value = null;
    } catch (cause) {
      apiError.value = cause instanceof Error ? cause.message : '读取知识库失败';
    } finally {
      documentsLoading.value = false;
    }
  }

  async function refreshHealth() {
    try {
      health.value = await getHealth();
    } catch {
      health.value = null;
    }
  }

  async function addDocument(file: File, knowledgeBaseId: string, headerRows = 1) {
    if (file.size > 5 * 1024 * 1024) throw new Error('单个文件不能超过 5 MB。');
    const extension = file.name.split('.').pop()?.toLocaleLowerCase();
    if (!extension || !['pdf', 'docx', 'xlsx', 'md', 'txt', 'png', 'jpg', 'jpeg'].includes(extension)) {
      throw new Error('支持 PDF、DOCX、XLSX、MD、TXT、PNG 和 JPEG 文件。');
    }
    if (uploadPending.value) throw new Error('请等待当前文件上传完成。');

    uploadPending.value = true;
    try {
      const record = await uploadDocumentV2(knowledgeBaseId, file, {
        displayName: file.name,
        headerRows,
      });
      await refreshDocuments();
      return record;
    } finally {
      uploadPending.value = false;
    }
  }

  let refreshTimer: ReturnType<typeof setInterval> | undefined;
  onMounted(() => {
    void Promise.all([refreshDocuments(), refreshHealth()]);
    refreshTimer = setInterval(() => {
      if (pendingCount.value > 0) void refreshDocuments();
    }, 5000);
  });
  onUnmounted(() => {
    if (refreshTimer) clearInterval(refreshTimer);
  });

  return {
    documents: readonly(documents),
    health: readonly(health),
    documentsLoading: readonly(documentsLoading),
    uploadPending: readonly(uploadPending),
    apiError: readonly(apiError),
    pendingCount,
    activeCount,
    refreshDocuments,
    addDocument,
  };
}
