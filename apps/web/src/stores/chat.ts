import { computed, ref, shallowRef } from 'vue';
import { defineStore } from 'pinia';
import { deleteJson, getJson, patchJson, postJson } from '../api/pinrag';
import type { ChatMessage, QuestionAnswer } from '../types/workbench';
import { demoActivity, isDemoMode } from '../demo/data';

export interface ConversationSummary {
  id: string;
  workspaceId: string;
  title: string;
  knowledgeBaseIds: string[];
  createdAt: string;
  updatedAt: string;
}

/**
 * Shared server-persisted chat store consumed identically by the sidebar
 * quick-chat panel and the standalone /workspaces/:workspaceId/chat/:conversationId? view (F07).
 */
export const useChatStore = defineStore('chat', () => {
  const conversations = ref<ConversationSummary[]>([]);
  const activeConversationId = shallowRef<string | null>(null);
  const messages = ref<ChatMessage[]>([]);
  const selectedKbIds = ref<string[]>([]);
  const pending = shallowRef(false);
  const error = shallowRef<string | null>(null);
  const hasMessages = computed(() => messages.value.length > 0);
  let abortController: AbortController | null = null;

  async function loadConversations(workspaceId: string, search = '') {
    if (isDemoMode()) {
      conversations.value = [
        {
          id: 'demo-conversation',
          workspaceId,
          title: '电商客服演示问答',
          knowledgeBaseIds: ['demo-kb-commerce-support'],
          createdAt: '2026-12-25T09:00:00.000Z',
          updatedAt: '2026-12-25T10:12:00.000Z',
        },
      ].filter((item) => !search.trim() || item.title.includes(search.trim()));
      return;
    }
    const qs = new URLSearchParams({ workspaceId });
    if (search.trim()) qs.set('search', search.trim());
    const res = await getJson<{ items: ConversationSummary[] }>(`/v2/conversations?${qs}`);
    conversations.value = res.items;
  }

  async function createConversation(workspaceId: string, title = '新对话') {
    if (isDemoMode()) {
      const conv: ConversationSummary = {
        id: 'demo-conversation',
        workspaceId,
        title,
        knowledgeBaseIds: ['demo-kb-commerce-support'],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      conversations.value = [conv, ...conversations.value.filter((item) => item.id !== conv.id)];
      activeConversationId.value = conv.id;
      messages.value = [];
      return conv;
    }
    const conv = await postJson<ConversationSummary>('/v2/conversations', {
      workspaceId,
      title,
      knowledgeBaseIds: selectedKbIds.value,
    });
    conversations.value = [conv, ...conversations.value];
    activeConversationId.value = conv.id;
    messages.value = [];
    return conv;
  }

  async function openConversation(conversationId: string) {
    activeConversationId.value = conversationId;
    error.value = null;
    const res = await getJson<{ items: ChatMessage[] }>(`/v2/conversations/${conversationId}/messages`);
    messages.value = res.items;
  }

  async function renameConversation(id: string, title: string) {
    await patchJson(`/v2/conversations/${id}`, { title });
    conversations.value = conversations.value.map((c) => (c.id === id ? { ...c, title } : c));
  }

  async function archiveConversation(id: string) {
    await deleteJson(`/v2/conversations/${id}`);
    conversations.value = conversations.value.filter((c) => c.id !== id);
    if (activeConversationId.value === id) {
      activeConversationId.value = null;
      messages.value = [];
    }
  }

  async function sendQuestion(workspaceId: string, question: string, resolvedQueryOverride?: string) {
    const trimmed = question.trim();
    if (!trimmed || pending.value) return;
    error.value = null;
    pending.value = true;
    abortController?.abort();
    abortController = new AbortController();

    try {
      if (isDemoMode()) {
        const optimisticUser: ChatMessage = {
          id: `temp-${Date.now()}`,
          role: 'user',
          content: trimmed,
        };
        messages.value = [...messages.value, optimisticUser];
        await new Promise((resolve) => setTimeout(resolve, 420));
        const activity = demoActivity.find((item) => trimmed.includes(item.question.slice(0, 6))) ?? demoActivity[0];
        const result: QuestionAnswer = {
          requestId: `demo-request-${Date.now()}`,
          status: activity.status,
          reason: activity.status === 'green' ? 'SUPPORTED' : activity.status === 'yellow' ? 'AMBIGUOUS' : 'NO_EVIDENCE',
          answer: activity.status === 'red' ? null : activity.answer,
          citations:
            activity.status === 'red'
              ? []
              : [
                  {
                    id: `demo-citation-${activity.id}`,
                    documentId: 'demo-document',
                    displayName: activity.source.split(' · ')[0],
                    versionId: 'demo-version',
                    text: activity.answer,
                    location: { kind: 'text', line: 12 },
                    evidenceOrigin: 'canonical',
                    active: true,
                  },
                ],
          generationCalled: false,
        };
        const assistantMessage: ChatMessage = {
          id: `demo-message-${Date.now()}`,
          role: 'assistant',
          content: result.answer ?? '',
          status: result.status,
          reason: result.reason,
          citations: result.citations,
          requestId: result.requestId,
          result,
        };
        messages.value = [...messages.value.filter((m) => m.id !== optimisticUser.id), optimisticUser, assistantMessage];
        return;
      }
      let convId = activeConversationId.value;
      if (!convId) {
        const created = await createConversation(workspaceId, trimmed.slice(0, 24));
        convId = created.id;
      }
      const optimisticUser: ChatMessage = {
        id: `temp-${Date.now()}`,
        role: 'user',
        content: trimmed,
      };
      messages.value = [...messages.value, optimisticUser];
      const res = await postJson<{
        userMessage: ChatMessage;
        assistantMessage: ChatMessage;
        answer?: QuestionAnswer;
      }>(
        `/v2/conversations/${convId}/messages`,
        {
          question: trimmed,
          ...(resolvedQueryOverride ? { resolvedQueryOverride } : {}),
          ...(selectedKbIds.value.length ? { knowledgeBaseIds: selectedKbIds.value } : {}),
        },
        abortController.signal,
      );
      messages.value = [
        ...messages.value.filter((m) => m.id !== optimisticUser.id),
        res.userMessage,
        { ...res.assistantMessage, result: res.answer },
      ];
    } catch (e) {
      if ((e as Error)?.name === 'AbortError') return;
      error.value = e instanceof Error ? e.message : '问答请求失败';
    } finally {
      pending.value = false;
      abortController = null;
    }
  }

  function stopPending() {
    abortController?.abort();
    pending.value = false;
  }

  async function sendFeedback(
    workspaceId: string,
    payload: { requestId?: string; messageId?: string; rating: 'up' | 'down'; category?: string; comment?: string },
  ) {
    return postJson('/v2/feedback', { workspaceId, ...payload });
  }

  async function exportActive(format: 'markdown' | 'json') {
    if (!activeConversationId.value) return null;
    return postJson<{ format: string; title: string; content?: string; messages?: unknown[] }>(
      `/v2/conversations/${activeConversationId.value}/exports`,
      { format },
    );
  }

  return {
    conversations,
    activeConversationId,
    messages,
    selectedKbIds,
    pending,
    error,
    hasMessages,
    loadConversations,
    createConversation,
    openConversation,
    renameConversation,
    archiveConversation,
    sendQuestion,
    stopPending,
    sendFeedback,
    exportActive,
  };
});
