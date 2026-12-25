<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { NAlert, NButton, NCard, NTag } from 'naive-ui';
import { getJson } from '../../api/pinrag';
import { useAuthStore } from '../../stores/auth';
import { resolveEmbeddingDisplay } from '../../utils/format';

interface MetricsPayload {
  documents: { documentCount: number; versionCount: number; activeVersionCount: number; activeChunkCount: number };
  jobs: { pendingJobs: number; succeededJobs: number; failedJobs: number };
  questions: {
    totalRequests: number;
    greenCount: number;
    yellowCount: number;
    redCount: number;
    errorCount: number;
    p50LatencyMs: number | null;
    p95LatencyMs: number | null;
  };
  feedback: { openFeedback: number; upVotes: number; downVotes: number };
}

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const metrics = ref<MetricsPayload | null>(null);
const error = shallowRef<string | null>(null);
const loading = shallowRef(false);

const wsId = computed(() => String(route.params.workspaceId || auth.activeWorkspaceId));
const embeddingInfo = computed(() => resolveEmbeddingDisplay(auth.systemStatus));

async function loadMetrics(id: string) {
  if (!id || id === 'default') return;
  loading.value = true;
  error.value = null;
  try {
    metrics.value = await getJson<MetricsPayload>(`/v2/metrics?workspaceId=${encodeURIComponent(id)}`);
  } catch (e) {
    error.value = e instanceof Error ? e.message : '读取工作台统计失败';
  } finally {
    loading.value = false;
  }
}

watch(wsId, (id) => void loadMetrics(id), { immediate: true });
</script>

<template>
  <div class="overview-page">
    <section class="welcome-header">
      <div>
        <div class="welcome-date"><span class="date-dash"></span> PINRAG WORKSPACE</div>
        <h1>工作台概况</h1>
        <p>所有文档数、版本数、切片数、任务积压与分位数均来自 PostgreSQL 实时统计。</p>
      </div>
      <div class="quick-btns">
        <NButton type="primary" @click="router.push(`/workspaces/${wsId}/knowledge-bases`)">管理知识库</NButton>
        <NButton @click="router.push(`/workspaces/${wsId}/chat`)">进入独立问答</NButton>
        <NButton @click="router.push(`/workspaces/${wsId}/evaluations`)">质量评测</NButton>
      </div>
    </section>

    <NAlert v-if="auth.systemStatus?.cookieSecurityMode === 'lan_http_insecure_opt_in'" type="warning" title="当前处于显式内网 HTTP Cookie 模式">
      生产 HTTPS 部署请关闭 <code>ALLOW_INSECURE_LAN_HTTP_COOKIE</code> 以强制 <code>Secure</code> 属性。
    </NAlert>
    <NAlert v-if="error" type="error" :title="error" />

    <section class="overview-strip" aria-label="真实统计概况">
      <article class="overview-card">
        <div class="overview-card-label"><span>逻辑文档 / 生效版本</span></div>
        <div class="overview-value">
          {{ metrics ? metrics.documents.documentCount : '—' }}
          <small> / {{ metrics ? metrics.documents.activeVersionCount : '—' }} 版</small>
        </div>
        <div class="overview-foot">
          历史总版本 {{ metrics?.documents.versionCount ?? '—' }} · 生效切片 {{ metrics?.documents.activeChunkCount ?? '—' }}
        </div>
      </article>
      <article class="overview-card">
        <div class="overview-card-label"><span>后台任务队列</span></div>
        <div class="overview-value">
          {{ metrics ? metrics.jobs.pendingJobs : '—' }}<small> 处理中</small>
        </div>
        <div class="overview-foot">
          成功 {{ metrics?.jobs.succeededJobs ?? '—' }} · 失败 {{ metrics?.jobs.failedJobs ?? '—' }}
        </div>
      </article>
      <article class="overview-card">
        <div class="overview-card-label"><span>问答三态分布</span></div>
        <div class="overview-value">{{ metrics ? metrics.questions.totalRequests : '—' }}<small> 次</small></div>
        <div class="overview-foot">
          绿 {{ metrics?.questions.greenCount ?? 0 }} · 黄 {{ metrics?.questions.yellowCount ?? 0 }} · 红 {{ metrics?.questions.redCount ?? 0 }} · 错误 {{ metrics?.questions.errorCount ?? 0 }}
        </div>
      </article>
      <article class="overview-card">
        <div class="overview-card-label"><span>向量服务</span></div>
        <div class="overview-value overview-model-value">{{ embeddingInfo.shortLabel }}</div>
        <div class="overview-foot">{{ embeddingInfo.label }}</div>
      </article>
    </section>

    <div class="grid-two">
      <NCard title="延迟分位数与反馈">
        <p>P50 延迟：<strong>{{ metrics?.questions.p50LatencyMs != null ? `${Math.round(metrics.questions.p50LatencyMs)} ms` : '无样本' }}</strong></p>
        <p>P95 延迟：<strong>{{ metrics?.questions.p95LatencyMs != null ? `${Math.round(metrics.questions.p95LatencyMs)} ms` : '无样本' }}</strong></p>
        <p>待处理反馈：<strong>{{ metrics?.feedback.openFeedback ?? 0 }}</strong>（赞 {{ metrics?.feedback.upVotes ?? 0 }} / 踩 {{ metrics?.feedback.downVotes ?? 0 }}）</p>
      </NCard>
      <NCard title="服务能力与依赖状态">
        <div class="cap-tags">
          <NTag :type="auth.systemStatus?.dbPool.listenerConnected ? 'success' : 'warning'">
            LISTEN 频道：{{ auth.systemStatus?.dbPool.listenerConnected ? '已连接' : '重连中' }}
          </NTag>
          <NTag :type="auth.systemStatus?.rerank.configured ? 'success' : 'default'">
            Rerank：{{ auth.systemStatus?.rerank.configured ? auth.systemStatus.rerank.adapterId : '未配置' }}
          </NTag>
          <NTag :type="auth.systemStatus?.generation.configured ? 'success' : 'default'">
            生成模型：{{ auth.systemStatus?.generation.configured ? '已配置' : '离线逐字模式' }}
          </NTag>
          <NTag :type="auth.systemStatus?.parserService.reachable ? 'success' : 'default'">
            Docling/OCR：{{ auth.systemStatus?.parserService.reachable ? '在线' : '未启用' }}
          </NTag>
          <NTag :type="auth.systemStatus?.sandboxService.reachable ? 'success' : 'default'">
            插件沙箱：{{ auth.systemStatus?.sandboxService.reachable ? '在线' : '未启用' }}
          </NTag>
        </div>
      </NCard>
    </div>
  </div>
</template>

<style scoped>
.overview-page { display: flex; flex-direction: column; gap: 18px; }
.quick-btns { display: flex; gap: 8px; flex-wrap: wrap; }
.grid-two { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 16px; }
.cap-tags { display: flex; flex-wrap: wrap; gap: 8px; }
</style>
