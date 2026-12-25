<script setup lang="ts">
import { computed, nextTick, shallowRef, useTemplateRef, watch } from 'vue';
import { useRouter } from 'vue-router';
import {
  ArrowUpOutline,
  CheckmarkCircleOutline,
  CloseCircleOutline,
  DocumentTextOutline,
  EllipseOutline,
  HelpCircleOutline,
  SparklesOutline,
  StopOutline,
} from '@vicons/ionicons5';
import { NIcon, NInput } from 'naive-ui';
import { useAuthStore } from '../stores/auth';
import { useChatStore } from '../stores/chat';
import { formatLocationLabel, originLabel, resolveEmbeddingDisplay, reviewStatusLabel } from '../utils/format';

const props = defineProps<{ connected: boolean }>();
const router = useRouter();
const auth = useAuthStore();
const chat = useChatStore();

const draft = shallowRef('');
const messagesElement = useTemplateRef<HTMLDivElement>('messagesElement');
const composerElement = useTemplateRef<HTMLTextAreaElement>('composerElement');

// F02 fix: friendly embedding display label instead of raw `Embedding · hash`
const embeddingInfo = computed(() => resolveEmbeddingDisplay(auth.systemStatus));

function resultLabel(status?: string) {
  if (status === 'green') return '证据支持';
  if (status === 'yellow') return '建议核对';
  if (status === 'red') return '证据不足';
  return '已回复';
}

function bubbleText(content: string, status?: string, reason?: string) {
  if (content) return content;
  if (status === 'red') return '当前授权知识库中无足够证据（未调用最终生成模型）。';
  if (status === 'yellow') return `找到相关候选，但状态为 ${reason ?? 'PARTIAL'}，请核对原文。`;
  return '无直答内容。';
}

async function submit(question = draft.value) {
  const value = question.trim();
  if (!value || chat.pending || !props.connected || !auth.activeWorkspaceId) return;
  draft.value = '';
  await chat.sendQuestion(auth.activeWorkspaceId, value);
  await nextTick();
  messagesElement.value?.scrollTo({ top: messagesElement.value.scrollHeight, behavior: 'smooth' });
}

function openCitation(documentId?: string, versionId?: string, chunkId?: string) {
  if (!documentId) return;
  void router.push({
    path: `/documents/${documentId}`,
    query: { versionId, chunkId },
  });
}

function focusComposer() {
  composerElement.value?.focus();
}

watch(
  () => chat.messages.length,
  async () => {
    await nextTick();
    messagesElement.value?.scrollTo({ top: messagesElement.value.scrollHeight });
  },
);

defineExpose({ focusComposer });
</script>

<template>
  <aside id="assistant-panel" class="assistant-panel">
    <header class="assistant-header">
      <div class="assistant-heading-icon">
        <NIcon :size="18"><SparklesOutline /></NIcon>
      </div>
      <div class="assistant-heading-copy">
        <strong>快捷问答</strong>
        <span>
          <i :class="{ 'connection-dot-off': !connected }"></i>
          {{ connected ? '同源会话同步' : '等待连接 API' }}
        </span>
      </div>
      <button
        class="assistant-header-action"
        type="button"
        title="新建对话"
        @click="auth.activeWorkspaceId && chat.createConversation(auth.activeWorkspaceId)"
      >
        ＋
      </button>
    </header>

    <div ref="messagesElement" class="assistant-messages">
      <div v-if="!chat.hasMessages" class="assistant-welcome">
        <div class="welcome-orbit"><span></span><NIcon :size="24"><SparklesOutline /></NIcon></div>
        <span class="welcome-overline">SHARED SESSION</span>
        <h3>答案有据，<br />随时核对原文。</h3>
        <p>侧栏快捷问答与独立问答页面共享同一服务端会话。</p>
      </div>

      <template v-else>
        <article
          v-for="msg in chat.messages"
          :key="msg.id"
          class="message-row"
          :class="`message-${msg.role}`"
        >
          <div v-if="msg.role === 'assistant'" class="message-avatar">
            <NIcon :size="15"><SparklesOutline /></NIcon>
          </div>
          <div class="message-content-wrap">
            <div class="message-author">{{ msg.role === 'assistant' ? 'PinRAG' : '你' }}</div>
            <div class="message-bubble" :class="{ 'message-bubble-user': msg.role === 'user' }">
              {{ bubbleText(msg.content, msg.status, msg.reason) }}
            </div>
            <div v-if="msg.status" class="answer-meta-row">
              <span class="answer-status" :class="`answer-status-${msg.status}`">
                <NIcon :size="13">
                  <CheckmarkCircleOutline v-if="msg.status === 'green'" />
                  <HelpCircleOutline v-else-if="msg.status === 'yellow'" />
                  <CloseCircleOutline v-else />
                </NIcon>
                {{ resultLabel(msg.status) }} · {{ msg.reason }}
              </span>
            </div>
            <div v-if="msg.citations?.length" class="citation-stack">
              <button
                v-for="cit in msg.citations"
                :key="cit.id"
                type="button"
                class="citation-card citation-clickable"
                @click="openCitation(cit.documentId, cit.versionId, cit.id)"
              >
                <div class="citation-file">
                  <NIcon :size="14"><DocumentTextOutline /></NIcon>
                  <strong>{{ cit.displayName ?? cit.key ?? '文档' }}</strong>
                  <span>{{ formatLocationLabel(cit.location) }}</span>
                </div>
                <div class="citation-origin-line">
                  <span>{{ originLabel(cit.evidenceOrigin) }}</span>
                  <span>{{ reviewStatusLabel(cit.reviewStatus) }}</span>
                </div>
                <p>{{ cit.text }}</p>
              </button>
            </div>
          </div>
        </article>
      </template>
      <p v-if="chat.error" class="chat-error-banner" role="alert">{{ chat.error }}</p>
    </div>

    <footer class="assistant-composer-wrap">
      <div class="composer-shell" :class="{ 'composer-disabled': !connected }">
        <NInput
          ref="composerElement"
          v-model:value="draft"
          type="textarea"
          :autosize="{ minRows: 1, maxRows: 4 }"
          :placeholder="connected ? '围绕授权知识库提问…' : '连接 API 后开始提问'"
          :disabled="!connected || chat.pending"
          @keydown.enter.exact.prevent="submit()"
        />
        <button
          v-if="chat.pending"
          class="send-button"
          type="button"
          aria-label="停止生成"
          @click="chat.stopPending()"
        >
          <NIcon :size="17"><StopOutline /></NIcon>
        </button>
        <button
          v-else
          class="send-button"
          type="button"
          aria-label="发送问题"
          :disabled="!connected || !draft.trim()"
          @click="submit()"
        >
          <NIcon :size="17"><ArrowUpOutline /></NIcon>
        </button>
      </div>
      <div class="composer-caption">
        <span :title="embeddingInfo.detail">
          <NIcon :size="12"><EllipseOutline /></NIcon>
          {{ embeddingInfo.label }}
        </span>
        <span>Enter 发送</span>
      </div>
    </footer>
  </aside>
</template>

<style scoped>
.citation-clickable {
  text-align: left;
  width: 100%;
  cursor: pointer;
}
.citation-origin-line {
  display: flex;
  gap: 8px;
  font-size: 11px;
  opacity: 0.8;
  margin-bottom: 4px;
}
.chat-error-banner {
  color: #dc2626;
  font-size: 12px;
  padding: 6px 8px;
}
</style>
