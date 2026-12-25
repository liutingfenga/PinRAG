<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { NAlert, NButton, NCard, NInput, NInputNumber, NSelect, NTabPane, NTabs, NTag, useMessage } from 'naive-ui';
import { deleteJson, getJson, postJson } from '../../api/pinrag';
import { useAuthStore } from '../../stores/auth';
import { resolveEmbeddingDisplay } from '../../utils/format';

interface ModelCfgRow {
  id: string;
  role: string;
  name: string;
  provider: string;
  endpointUrl: string | null;
  modelName: string;
  dims: number | null;
  adapterId: string | null;
  active: boolean;
  hasSecret: boolean;
  secretMask: string | null;
  lastTestOk: boolean | null;
  lastTestError: string | null;
}

interface MemberRow {
  userId: string;
  email: string;
  displayName: string;
  role: string;
}

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const message = useMessage();
const wsId = computed(() => String(route.params.workspaceId || auth.activeWorkspaceId));
const activeTab = computed({
  get: () => String(route.params.section || 'models'),
  set: (val) => void router.replace(`/workspaces/${wsId.value}/settings/${val}`),
});

const modelsList = ref<ModelCfgRow[]>([]);
const members = ref<MemberRow[]>([]);
const capabilities = ref<Record<string, unknown> | null>(null);
const mRole = shallowRef<'embedding' | 'rerank' | 'llm' | 'query_rewrite' | 'entity_extract' | 'vision'>('embedding');
const mName = shallowRef('');
const mProvider = shallowRef('openai-compatible');
const mUrl = shallowRef('');
const mModel = shallowRef('');
const mDims = shallowRef<number | null>(1536);
const mAdapter = shallowRef('cohere_v1');
const mKey = shallowRef('');

const inviteEmail = shallowRef('');
const inviteRole = shallowRef<'admin' | 'editor' | 'viewer'>('editor');
const inviteTokenOnce = shallowRef('');

const embeddingInfo = computed(() => resolveEmbeddingDisplay(auth.systemStatus));

async function load() {
  if (!wsId.value || wsId.value === 'default') return;
  const [cap, mRes, memRes] = await Promise.all([
    getJson<Record<string, unknown>>('/v2/system/capabilities').catch(() => null),
    getJson<{ items: ModelCfgRow[] }>(`/v2/model-configs?workspaceId=${wsId.value}`).catch(() => ({ items: [] })),
    getJson<{ items: MemberRow[] }>(`/v2/workspaces/${wsId.value}/members`).catch(() => ({ items: [] })),
  ]);
  capabilities.value = cap;
  modelsList.value = mRes.items;
  members.value = memRes.items;
  await auth.refreshStatus();
}

async function addModel() {
  if (!mName.value.trim() || !mModel.value.trim()) return;
  try {
    await postJson('/v2/model-configs', {
      workspaceId: wsId.value,
      role: mRole.value,
      name: mName.value.trim(),
      provider: mProvider.value,
      endpointUrl: mUrl.value.trim() || undefined,
      modelName: mModel.value.trim(),
      dims: mRole.value === 'embedding' ? mDims.value ?? 1536 : undefined,
      adapterId: mRole.value === 'rerank' ? mAdapter.value : undefined,
      apiKey: mKey.value.trim() || undefined,
      active: false,
    });
    mName.value = '';
    mKey.value = '';
    message.success('模型配置草稿已保存（密钥已加密且不回显明文）');
    await load();
  } catch (e) {
    message.error(e instanceof Error ? e.message : '保存失败');
  }
}

async function testModel(id: string) {
  const res = await postJson<{ ok: boolean; latencyMs?: number; error?: string }>(`/v2/model-configs/${id}/test`);
  if (res.ok) message.success(`连通测试成功 (${res.latencyMs ?? 0} ms)`);
  else message.error(`测试失败：${res.error}`);
  await load();
}

async function removeModel(id: string) {
  await deleteJson(`/v2/model-configs/${id}`);
  await load();
}

async function createInvite() {
  if (!inviteEmail.value.trim()) return;
  const res = await postJson<{ token: string }>(`/v2/workspaces/${wsId.value}/invitations`, {
    email: inviteEmail.value.trim(),
    role: inviteRole.value,
  });
  inviteTokenOnce.value = res.token;
  inviteEmail.value = '';
  message.success('单次邀请令牌已生成');
}

watch(wsId, () => void load(), { immediate: true });
</script>

<template>
  <div class="set-page">
    <header>
      <h2>连接与设置</h2>
      <p>多角色模型、受控内网 HTTP 白名单（Ollama / vLLM / TEI）、Rerank 异构适配器、成员角色与系统能力。</p>
    </header>

    <NTabs v-model:value="activeTab" type="line">
      <NTabPane name="models" tab="模型与向量配置">
        <NAlert type="info" :title="`当前默认向量服务：${embeddingInfo.label}（${embeddingInfo.detail}）`" class="mb" />
        <NCard title="新增模型配置草稿" size="small" class="mb">
          <div class="grid">
            <NSelect
              v-model:value="mRole"
              :options="[
                { label: 'Embedding', value: 'embedding' },
                { label: 'Rerank', value: 'rerank' },
                { label: 'LLM', value: 'llm' },
                { label: 'Query Rewrite', value: 'query_rewrite' },
                { label: 'Entity Extract', value: 'entity_extract' },
                { label: 'Vision (VLM)', value: 'vision' },
              ]"
            />
            <NInput v-model:value="mName" placeholder="配置名称" />
            <NInput v-model:value="mProvider" placeholder="供应商标识" />
            <NInput v-model:value="mUrl" placeholder="HTTPS 或白名单内网 HTTP 端点" />
            <NInput v-model:value="mModel" placeholder="模型名称" />
            <NInputNumber v-if="mRole === 'embedding'" v-model:value="mDims" :min="1" :max="4096" placeholder="维度" />
            <NSelect
              v-if="mRole === 'rerank'"
              v-model:value="mAdapter"
              :options="[
                { label: 'cohere_v1', value: 'cohere_v1' },
                { label: 'jina_v1', value: 'jina_v1' },
                { label: 'tei_v1', value: 'tei_v1' },
                { label: 'bge_raw_v1', value: 'bge_raw_v1' },
                { label: 'dashscope_v1', value: 'dashscope_v1' },
              ]"
            />
            <NInput v-model:value="mKey" type="password" placeholder="API Key（仅加密保存）" />
          </div>
          <NButton type="primary" class="mt" @click="addModel">保存草稿</NButton>
        </NCard>

        <NCard v-for="m in modelsList" :key="m.id" size="small" class="mb">
          <div class="row-between">
            <div>
              <strong>{{ m.name }}</strong>
              <NTag size="tiny" class="gap">{{ m.role }}</NTag>
              <NTag size="tiny" type="info" class="gap">{{ m.modelName }}</NTag>
              <NTag v-if="m.hasSecret" size="tiny" type="success" class="gap">密钥 {{ m.secretMask }}</NTag>
              <div class="muted">{{ m.endpointUrl ?? '本地模式' }} {{ m.lastTestError ? `· 错误: ${m.lastTestError}` : '' }}</div>
            </div>
            <div class="row">
              <NButton size="tiny" @click="testModel(m.id)">连接测试</NButton>
              <NButton size="tiny" type="error" tertiary @click="removeModel(m.id)">删除</NButton>
            </div>
          </div>
        </NCard>
      </NTabPane>

      <NTabPane name="members" tab="成员与邀请">
        <NCard title="生成单次邀请" size="small" class="mb">
          <div class="row">
            <NInput v-model:value="inviteEmail" placeholder="受邀邮箱" class="inp" />
            <NSelect
              v-model:value="inviteRole"
              class="sel"
              :options="[
                { label: 'admin', value: 'admin' },
                { label: 'editor', value: 'editor' },
                { label: 'viewer', value: 'viewer' },
              ]"
            />
            <NButton type="primary" @click="createInvite">创建邀请</NButton>
          </div>
          <NAlert v-if="inviteTokenOnce" type="warning" title="邀请令牌（仅展示一次）" class="mt">
            <code>{{ inviteTokenOnce }}</code>
          </NAlert>
        </NCard>
        <div v-for="mem in members" :key="mem.userId" class="mem-row">
          <span><strong>{{ mem.displayName }}</strong> · {{ mem.email }}</span>
          <NTag size="small">{{ mem.role }}</NTag>
        </div>
      </NTabPane>

      <NTabPane name="workspace" tab="系统状态与能力">
        <NAlert
          :type="auth.systemStatus?.cookieSecurityMode === 'strict_https' ? 'success' : 'warning'"
          :title="`Cookie 安全模式：${auth.systemStatus?.cookieSecurityMode ?? '未知'}`"
          class="mb"
        />
        <NCard title="服务端能力协商（/v2/system/capabilities）" size="small">
          <pre class="pre">{{ JSON.stringify(capabilities, null, 2) }}</pre>
        </NCard>
      </NTabPane>
    </NTabs>
  </div>
</template>

<style scoped>
.set-page { display: flex; flex-direction: column; gap: 14px; }
.set-page h2 { margin: 0 0 4px; }
.set-page p { margin: 0; font-size: 13px; color: #64748b; }
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 10px; }
.row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.row-between { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; }
.mb { margin-bottom: 10px; }
.mt { margin-top: 10px; }
.gap { margin-left: 6px; }
.inp { width: 220px; }
.sel { width: 130px; }
.muted { font-size: 12px; color: #64748b; margin-top: 4px; }
.mem-row { display: flex; justify-content: space-between; padding: 10px; border: 1px solid #e2e8f0; border-radius: 8px; margin-bottom: 8px; }
.pre { font-size: 12px; margin: 0; overflow-x: auto; }
</style>
