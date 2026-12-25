<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { NButton, NCard, NInput, NTag, useMessage } from 'naive-ui';
import { useAuthStore } from '../../stores/auth';
import { useChatStore } from '../../stores/chat';
import { formatLocationLabel, originLabel, reviewStatusLabel } from '../../utils/format';
import { renderSafeMarkdown } from '../../utils/markdown';

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const chat = useChatStore();
const message = useMessage();

const wsId = computed(() => String(route.params.workspaceId || auth.activeWorkspaceId));
const draft = shallowRef('');
const rewriteOverride = shallowRef('');
const searchConv = shallowRef('');

async function submit() {
  if (!draft.value.trim()) return;
  const q = draft.value;
  const override = rewriteOverride.value.trim() || undefined;
  draft.value = '';
  rewriteOverride.value = '';
  await chat.sendQuestion(wsId.value, q, override);
  if (chat.activeConversationId && route.params.conversationId !== chat.activeConversationId) {
    void router.replace(`/workspaces/${wsId.value}/chat/${chat.activeConversationId}`);
  }
}

async function newChat() {
  const conv = await chat.createConversation(wsId.value);
  void router.push(`/workspaces/${wsId.value}/chat/${conv.id}`);
}

async function exportConv(format: 'markdown' | 'json') {
  const res = await chat.exportActive(format);
  if (!res) return;
  const text = format === 'json' ? JSON.stringify(res, null, 2) : res.content ?? '';
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${res.title}.${format === 'json' ? 'json' : 'md'}`;
  a.click();
  URL.revokeObjectURL(a.href);
}

async function feedback(rating: 'up' | 'down', requestId?: string, messageId?: string) {
  await chat.sendFeedback(wsId.value, { rating, requestId, messageId });
  message.success('感谢反馈');
}

watch(
  [wsId, searchConv],
  () => {
    if (wsId.value && wsId.value !== 'default') {
      void chat.loadConversations(wsId.value, searchConv.value);
    }
  },
  { immediate: true },
);
watch(
  () => route.params.conversationId,
  (id) => {
    if (typeof id === 'string' && id) void chat.openConversation(id);
  },
  { immediate: true },
);
</script>

<template>
  <div class="chat-layout">
    <aside class="conv-sidebar">
      <NButton type="primary" block @click="newChat">新建会话</NButton>
      <NInput v-model:value="searchConv" placeholder="搜索会话" clearable class="conv-search" />
      <div class="conv-list">
        <div
          v-for="c in chat.conversations"
          :key="c.id"
          class="conv-item"
          :class="{ 'conv-active': chat.activeConversationId === c.id }"
          @click="router.push(`/workspaces/${wsId}/chat/${c.id}`)"
        >
          <span class="conv-title">{{ c.title }}</span>
          <NButton size="tiny" quaternary type="error" @click.stop="chat.archiveConversation(c.id)">删</NButton>
        </div>
      </div>
    </aside>

    <section class="chat-main">
      <header class="chat-top">
        <h2>独立知识问答</h2>
        <div class="chat-top-actions">
          <NButton size="small" :disabled="!chat.activeConversationId" @click="exportConv('markdown')">导出 Markdown</NButton>
          <NButton size="small" :disabled="!chat.activeConversationId" @click="exportConv('json')">导出 JSON</NButton>
        </div>
      </header>

      <div class="msg-scroll">
        <NCard v-for="m in chat.messages" :key="m.id" size="small" class="msg-card" :title="m.role === 'user' ? '用户' : 'PinRAG'">
          <template v-if="m.status" #header-extra>
            <NTag size="small" :type="m.status === 'green' ? 'success' : m.status === 'yellow' ? 'warning' : 'error'">
              {{ m.status }} / {{ m.reason }}
            </NTag>
          </template>
          <p v-if="m.resolvedQuery && m.resolvedQuery !== m.content" class="resolved-note">
            本次检索问题：<strong>{{ m.resolvedQuery }}</strong>
          </p>
          <div
            v-if="m.content"
            class="msg-body"
            v-html="renderSafeMarkdown(m.content)"
          ></div>
          <p v-else class="msg-empty">
            {{ m.status === 'red' ? '证据不足，未调用最终答案生成模型。' : '存在歧义或证据不完整，请核对下方候选原文。' }}
          </p>

          <div v-if="m.citations?.length" class="cit-list">
            <div v-for="c in m.citations" :key="c.id" class="cit-box">
              <div class="cit-head">
                <button
                  type="button"
                  class="cit-link"
                  @click="c.documentId && router.push({ path: `/documents/${c.documentId}`, query: { versionId: c.versionId, chunkId: c.id } })"
                >
                  {{ c.displayName ?? c.key ?? '文档' }} · {{ formatLocationLabel(c.location) }}
                </button>
                <NTag size="tiny">{{ originLabel(c.evidenceOrigin) }}</NTag>
                <NTag size="tiny" :type="c.reviewStatus === 'approved' ? 'success' : 'warning'">
                  {{ reviewStatusLabel(c.reviewStatus) }}
                </NTag>
              </div>
              <p class="cit-text">{{ c.text }}</p>
            </div>
          </div>

          <div v-if="m.role === 'assistant'" class="fb-row">
            <NButton size="tiny" @click="feedback('up', m.requestId, m.id)">赞</NButton>
            <NButton size="tiny" @click="feedback('down', m.requestId, m.id)">踩</NButton>
          </div>
        </NCard>
      </div>

      <footer class="composer-area">
        <NInput v-model:value="rewriteOverride" size="small" placeholder="可选：手动编辑本次检索问题（多轮消歧）" />
        <div class="composer-row">
          <NInput
            v-model:value="draft"
            type="textarea"
            :autosize="{ minRows: 2, maxRows: 4 }"
            placeholder="输入问题，Enter 发送…"
            @keydown.enter.exact.prevent="submit"
          />
          <NButton v-if="chat.pending" type="warning" @click="chat.stopPending()">停止</NButton>
          <NButton v-else type="primary" :disabled="!draft.trim()" @click="submit">发送</NButton>
        </div>
      </footer>
    </section>
  </div>
</template>

<style scoped>
.chat-layout { display: grid; grid-template-columns: 240px 1fr; gap: 16px; min-height: 75vh; }
.conv-sidebar { display: flex; flex-direction: column; gap: 10px; border-right: 1px solid #e2e8f0; padding-right: 12px; }
.conv-list { display: flex; flex-direction: column; gap: 6px; overflow-y: auto; }
.conv-item { display: flex; justify-content: space-between; align-items: center; padding: 8px; border-radius: 8px; cursor: pointer; }
.conv-active { background: #eff6ff; color: #1d4ed8; font-weight: 500; }
.conv-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; }
.chat-main { display: flex; flex-direction: column; gap: 12px; }
.chat-top { display: flex; justify-content: space-between; align-items: center; }
.chat-top h2 { margin: 0; }
.chat-top-actions { display: flex; gap: 8px; }
.msg-scroll { flex: 1; display: flex; flex-direction: column; gap: 10px; max-height: 60vh; overflow-y: auto; }
.resolved-note { font-size: 12px; color: #2563eb; margin: 0 0 6px; }
.msg-empty { font-size: 13px; color: #64748b; }
.cit-list { display: flex; flex-direction: column; gap: 6px; margin-top: 8px; }
.cit-box { padding: 8px; border: 1px solid #e2e8f0; border-radius: 6px; background: #f8fafc; }
.cit-head { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; margin-bottom: 4px; }
.cit-link { background: none; border: none; padding: 0; color: #2563eb; cursor: pointer; font-weight: 500; font-size: 12px; }
.cit-text { margin: 0; font-size: 12px; }
.fb-row { display: flex; gap: 6px; margin-top: 8px; }
.composer-area { display: flex; flex-direction: column; gap: 8px; }
.composer-row { display: flex; gap: 8px; align-items: flex-end; }
@media (max-width: 900px) { .chat-layout { grid-template-columns: 1fr; } }
</style>
