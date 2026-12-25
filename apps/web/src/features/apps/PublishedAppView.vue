<script setup lang="ts">
import { computed, onMounted, ref, shallowRef } from 'vue';
import { useRoute } from 'vue-router';
import { NButton, NCard, NInput, NTag } from 'naive-ui';
import { getJson, postJson } from '../../api/pinrag';
import type { QuestionAnswer } from '../../types/workbench';
import { formatLocationLabel } from '../../utils/format';

const route = useRoute();
const token = computed(() => String(route.params.token));
const isEmbed = computed(() => Boolean(route.meta.embed));

const meta = ref<{ name: string; welcomeMessage: string; suggestedQuestions: string[] } | null>(null);
const draft = shallowRef('');
const error = shallowRef('');
const history = ref<Array<{ q: string; a: QuestionAnswer }>>([]);
const busy = shallowRef(false);

async function loadMeta() {
  try {
    meta.value = await getJson(`/v2/published-apps/${encodeURIComponent(token.value)}`);
  } catch (e) {
    error.value = e instanceof Error ? e.message : '应用不可用或已停用';
  }
}

async function ask(q = draft.value) {
  const val = q.trim();
  if (!val || busy.value) return;
  busy.value = true;
  draft.value = '';
  try {
    const res = await postJson<QuestionAnswer>(
      `/v2/published-apps/${encodeURIComponent(token.value)}/questions`,
      { question: val },
    );
    history.value = [...history.value, { q: val, a: res }];
  } catch (e) {
    error.value = e instanceof Error ? e.message : '问答请求失败';
  } finally {
    busy.value = false;
  }
}

onMounted(loadMeta);
</script>

<template>
  <div class="pub-page" :class="{ 'pub-embed': isEmbed }">
    <NCard :title="meta?.name ?? 'PinRAG 应用问答'" class="pub-card">
      <p v-if="error" class="err" role="alert">{{ error }}</p>
      <p v-else class="welcome">{{ meta?.welcomeMessage }}</p>

      <div class="msgs">
        <div v-for="(h, i) in history" :key="i" class="turn">
          <div class="q">{{ h.q }}</div>
          <div class="a">
            <NTag size="tiny" :type="h.a.status === 'green' ? 'success' : h.a.status === 'yellow' ? 'warning' : 'error'">
              {{ h.a.status }} / {{ h.a.reason }}
            </NTag>
            <p>{{ h.a.answer ?? '无确定性直答内容，请核对引用。' }}</p>
            <div v-for="c in h.a.citations" :key="c.id" class="cit">
              <strong>{{ c.displayName ?? c.key }}</strong> · {{ formatLocationLabel(c.location) }}：{{ c.text }}
            </div>
          </div>
        </div>
      </div>

      <div class="composer">
        <NInput v-model:value="draft" placeholder="输入问题…" @keydown.enter.exact.prevent="ask()" />
        <NButton type="primary" :loading="busy" @click="ask()">发送</NButton>
      </div>
    </NCard>
  </div>
</template>

<style scoped>
.pub-page { min-height: 100vh; display: flex; justify-content: center; padding: 24px; background: #f4f6fb; }
.pub-embed { padding: 8px; background: transparent; }
.pub-card { width: 100%; max-width: 720px; }
.welcome { color: #64748b; font-size: 13px; }
.err { color: #dc2626; }
.msgs { display: flex; flex-direction: column; gap: 12px; margin: 12px 0; max-height: 60vh; overflow-y: auto; }
.q { font-weight: 600; margin-bottom: 4px; }
.a { padding: 8px; border: 1px solid #e2e8f0; border-radius: 8px; background: #fff; }
.cit { font-size: 12px; color: #475569; margin-top: 4px; }
.composer { display: flex; gap: 8px; }
</style>
