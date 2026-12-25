<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { NAlert, NButton, NCard, NTag } from 'naive-ui';
import { getJson } from '../../api/pinrag';
import { useAuthStore } from '../../stores/auth';
import { resolveEmbeddingDisplay } from '../../utils/format';
import { demoActivity, demoKnowledgeBases, demoMetrics, isDemoMode } from '../../demo/data';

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
const demoMode = computed(() => isDemoMode());

const wsId = computed(() => String(route.params.workspaceId || auth.activeWorkspaceId));
const embeddingInfo = computed(() => resolveEmbeddingDisplay(auth.systemStatus));
const overviewTitle = computed(() => (demoMode.value ? '电商客服工作台' : '工作台概况'));
const overviewDescription = computed(() =>
  demoMode.value
    ? '售前、物流与售后知识集中在一个可核验的工作台，所有回答都可以回到原文。'
    : '所有文档数、版本数、切片数、任务积压与分位数均来自 PostgreSQL 实时统计。',
);

async function loadMetrics(id: string) {
  if (demoMode.value) {
    metrics.value = demoMetrics;
    return;
  }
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

function openKnowledgeBase(id: string) {
  void router.push(`/knowledge-bases/${id}/documents`);
}

function activityStatusLabel(status: 'green' | 'yellow' | 'red') {
  if (status === 'green') return '证据支持';
  if (status === 'yellow') return '建议核对';
  return '证据不足';
}

watch(wsId, (id) => void loadMetrics(id), { immediate: true });
</script>

<template>
  <div class="overview-page">
    <section class="welcome-header">
      <div>
        <div class="welcome-date"><span class="date-dash"></span> PINRAG WORKSPACE <span v-if="demoMode" class="demo-badge">演示数据</span></div>
        <h1>{{ overviewTitle }}</h1>
        <p>{{ overviewDescription }}</p>
      </div>
      <div class="quick-btns">
        <NButton type="primary" @click="router.push(`/workspaces/${wsId}/knowledge-bases`)">管理知识库</NButton>
        <NButton @click="router.push(`/workspaces/${wsId}/chat`)">进入独立问答</NButton>
        <NButton @click="router.push(`/workspaces/${wsId}/evaluations`)">质量评测</NButton>
      </div>
    </section>

    <NAlert v-if="!demoMode && auth.systemStatus?.cookieSecurityMode === 'lan_http_insecure_opt_in'" type="warning" title="当前处于显式内网 HTTP Cookie 模式">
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

    <section v-if="demoMode" class="demo-section" aria-labelledby="demo-section-title">
      <div class="demo-section-heading">
        <div>
          <div class="section-kicker">DEMO DATASET</div>
          <h2 id="demo-section-title">电商客服运营数据</h2>
          <p>一套可直接体验的虚构数据，覆盖订单、物流、退款、售后与会员服务。</p>
        </div>
        <NTag type="success" round>12 份文档已生效</NTag>
      </div>

      <div class="demo-showcase-grid">
        <article class="demo-kb-card">
          <div class="demo-kb-card-head">
            <div class="demo-kb-icon">◈</div>
            <NTag type="success" size="small">已发布</NTag>
          </div>
          <h3>{{ demoKnowledgeBases[0].name }}</h3>
          <p>{{ demoKnowledgeBases[0].description }}</p>
          <div class="demo-kb-stats">
            <div><strong>8</strong><span>份文档</span></div>
            <div><strong>326</strong><span>条证据</span></div>
            <div><strong>92%</strong><span>覆盖率</span></div>
          </div>
          <div class="demo-progress" aria-label="索引覆盖率 92%"><span></span></div>
          <div class="demo-kb-foot"><span>索引修订 r12 · 图谱已启用</span><button type="button" @click="openKnowledgeBase(demoKnowledgeBases[0].id)">查看文档 →</button></div>
        </article>

        <article class="demo-activity-card">
          <div class="demo-activity-head">
            <div>
              <div class="section-kicker">RECENT QA</div>
              <h3>最近问答</h3>
            </div>
            <span class="demo-live-dot"><i></i>实时</span>
          </div>
          <div class="demo-activity-list">
            <div v-for="item in demoActivity" :key="item.id" class="demo-activity-row">
              <div class="demo-activity-status" :class="`demo-status-${item.status}`"></div>
              <div class="demo-activity-copy">
                <strong>{{ item.question }}</strong>
                <span>{{ item.answer }}</span>
                <small>{{ item.source }} · {{ item.time }}</small>
              </div>
              <span class="demo-activity-label" :class="`demo-label-${item.status}`">{{ activityStatusLabel(item.status) }}</span>
            </div>
          </div>
        </article>
      </div>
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
.overview-page { display: flex; flex-direction: column; gap: 24px; }
.quick-btns { display: flex; gap: 10px; flex-wrap: wrap; }
.grid-two { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 18px; }
.grid-two :deep(.n-card-header__main) { font-size: 18px; font-weight: 650; }
.grid-two :deep(.n-card__content) { font-size: 14px; line-height: 1.7; }
.cap-tags { display: flex; flex-wrap: wrap; gap: 8px; }
.demo-badge {
  display: inline-flex;
  align-items: center;
  padding: 3px 7px;
  border: 1px solid rgba(55, 105, 245, 0.18);
  border-radius: 999px;
  background: var(--blue-soft);
  color: var(--blue-ink);
  font-size: 8px;
  letter-spacing: 0;
}
.demo-section { display: flex; flex-direction: column; gap: 16px; }
.demo-section-heading { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; }
.section-kicker { color: var(--blue); font-size: 10px; font-weight: 700; letter-spacing: 1.35px; }
.demo-section-heading h2 { margin: 6px 0 4px; color: var(--text-strong); font-size: 24px; letter-spacing: -0.5px; }
.demo-section-heading p { margin: 0; color: var(--muted); font-size: 13px; }
.demo-showcase-grid { display: grid; grid-template-columns: minmax(280px, 0.82fr) minmax(460px, 1.18fr); gap: 16px; }
.demo-kb-card, .demo-activity-card { min-width: 0; padding: 22px; border: 1px solid var(--line); border-radius: 14px; background: var(--panel); box-shadow: var(--shadow); }
.demo-kb-card { border-color: rgba(55, 105, 245, 0.16); background: linear-gradient(145deg, var(--panel), var(--blue-soft)); }
.demo-kb-card-head, .demo-activity-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.demo-kb-icon { display: grid; place-items: center; width: 40px; height: 40px; border-radius: 11px; background: #eaf0ff; color: var(--blue); font-size: 22px; font-weight: 700; }
.demo-kb-card h3, .demo-activity-head h3 { margin: 16px 0 7px; color: var(--text-strong); font-size: 18px; letter-spacing: -0.25px; }
.demo-kb-card p { min-height: 42px; margin: 0; color: var(--muted); font-size: 13px; line-height: 1.65; }
.demo-kb-stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin: 22px 0 14px; }
.demo-kb-stats div { display: grid; gap: 2px; }
.demo-kb-stats strong { color: var(--text-strong); font: 700 27px Manrope, sans-serif; letter-spacing: -0.6px; }
.demo-kb-stats span { color: var(--muted-soft); font-size: 11px; }
.demo-progress { height: 6px; overflow: hidden; border-radius: 999px; background: rgba(55, 105, 245, 0.12); }
.demo-progress span { display: block; width: 92%; height: 100%; border-radius: inherit; background: linear-gradient(90deg, #3769f5, #6f92ff); }
.demo-kb-foot { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: 14px; color: var(--muted-soft); font-size: 11px; }
.demo-kb-foot button { border: 0; background: transparent; color: var(--blue); font-size: 12px; cursor: pointer; }
.demo-activity-head { align-items: flex-start; }
.demo-activity-head h3 { margin-top: 5px; }
.demo-live-dot { display: inline-flex; align-items: center; gap: 7px; color: var(--green); font-size: 11px; }
.demo-live-dot i { width: 7px; height: 7px; border-radius: 50%; background: var(--green); box-shadow: 0 0 0 4px rgba(38, 168, 120, 0.12); }
.demo-activity-list { display: grid; gap: 1px; margin-top: 12px; }
.demo-activity-row { display: grid; grid-template-columns: 9px minmax(0, 1fr) auto; gap: 12px; align-items: start; padding: 14px 0; border-top: 1px solid var(--line); }
.demo-activity-status { width: 9px; height: 9px; margin-top: 5px; border-radius: 50%; }
.demo-status-green { background: var(--green); box-shadow: 0 0 0 3px var(--green-soft); }
.demo-status-yellow { background: var(--orange); box-shadow: 0 0 0 3px var(--orange-soft); }
.demo-status-red { background: var(--red); box-shadow: 0 0 0 3px rgba(223, 100, 103, 0.12); }
.demo-activity-copy { display: grid; min-width: 0; gap: 5px; }
.demo-activity-copy strong { overflow: hidden; color: var(--text); font-size: 13px; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
.demo-activity-copy span { overflow: hidden; color: var(--muted); font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
.demo-activity-copy small { color: var(--muted-soft); font-size: 10px; }
.demo-activity-label { padding: 5px 8px; border-radius: 6px; font-size: 10px; white-space: nowrap; }
.demo-label-green { background: var(--green-soft); color: var(--green); }
.demo-label-yellow { background: var(--orange-soft); color: var(--orange); }
.demo-label-red { background: rgba(223, 100, 103, 0.1); color: var(--red); }
@media (max-width: 980px) {
  .demo-showcase-grid { grid-template-columns: 1fr; }
}
</style>
