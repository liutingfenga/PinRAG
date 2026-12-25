<script setup lang="ts">
import { onMounted, ref, shallowRef } from 'vue';
import { NButton, NCard, NForm, NFormItem, NInput, NTag, useMessage } from 'naive-ui';
import { deleteJson, getJson, postJson } from '../../api/pinrag';
import { useAuthStore } from '../../stores/auth';
import { formatDateTime } from '../../utils/format';

interface SessionRow {
  id: string;
  userAgent: string | null;
  ipAddress: string | null;
  lastSeenAt: string;
  expiresAt: string;
  current: boolean;
}

const auth = useAuthStore();
const message = useMessage();
const currentPassword = shallowRef('');
const newPassword = shallowRef('');
const sessions = ref<SessionRow[]>([]);
const saving = shallowRef(false);

async function loadSessions() {
  try {
    const res = await getJson<{ items: SessionRow[] }>('/v2/auth/sessions');
    sessions.value = res.items;
  } catch (e) {
    message.error(e instanceof Error ? e.message : '读取会话列表失败');
  }
}

async function changePassword() {
  saving.value = true;
  try {
    await postJson('/v2/auth/change-password', {
      currentPassword: currentPassword.value,
      newPassword: newPassword.value,
    });
    currentPassword.value = '';
    newPassword.value = '';
    message.success('密码已更新，其他设备会话已撤销。');
    await loadSessions();
  } catch (e) {
    message.error(e instanceof Error ? e.message : '修改密码失败');
  } finally {
    saving.value = false;
  }
}

async function revokeSession(id: string) {
  await deleteJson(`/v2/auth/sessions/${id}`);
  message.success('会话已撤销');
  await loadSessions();
}

onMounted(loadSessions);
</script>

<template>
  <div class="page-stack">
    <header class="page-head">
      <h2>账号与会话管理</h2>
      <p>{{ auth.user?.displayName }} · {{ auth.user?.email }}</p>
    </header>

    <NCard title="修改密码">
      <NForm class="pwd-form" @submit.prevent="changePassword">
        <NFormItem label="当前密码">
          <NInput v-model:value="currentPassword" type="password" />
        </NFormItem>
        <NFormItem label="新密码（至少 12 位）">
          <NInput v-model:value="newPassword" type="password" />
        </NFormItem>
        <NButton type="primary" :loading="saving" attr-type="submit">更新密码并撤销其他会话</NButton>
      </NForm>
    </NCard>

    <NCard title="活跃服务端会话">
      <div class="session-list">
        <div v-for="s in sessions" :key="s.id" class="session-row">
          <div>
            <strong>{{ s.userAgent ?? '未知客户端' }}</strong>
            <NTag v-if="s.current" size="small" type="success" class="tag-gap">当前会话</NTag>
            <div class="session-meta">
              IP: {{ s.ipAddress ?? '—' }} · 最近活跃: {{ formatDateTime(s.lastSeenAt) }} · 到期: {{ formatDateTime(s.expiresAt) }}
            </div>
          </div>
          <NButton v-if="!s.current" size="small" type="error" tertiary @click="revokeSession(s.id)">
            撤销
          </NButton>
        </div>
      </div>
    </NCard>
  </div>
</template>

<style scoped>
.page-stack { display: flex; flex-direction: column; gap: 16px; }
.page-head h2 { margin: 0 0 4px; }
.page-head p { margin: 0; color: #64748b; }
.pwd-form { max-width: 420px; }
.session-list { display: flex; flex-direction: column; gap: 10px; }
.session-row { display: flex; justify-content: space-between; align-items: center; padding: 10px; border: 1px solid #e2e8f0; border-radius: 8px; }
.session-meta { font-size: 12px; color: #64748b; margin-top: 4px; }
.tag-gap { margin-left: 8px; }
</style>
