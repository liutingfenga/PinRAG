<script setup lang="ts">
import { shallowRef } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { NButton, NCard, NForm, NFormItem, NInput, useMessage } from 'naive-ui';
import { useAuthStore } from '../../stores/auth';
import { postJson } from '../../api/pinrag';

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const message = useMessage();

const mode = shallowRef<'login' | 'invite'>('login');
const email = shallowRef('');
const password = shallowRef('');
const inviteToken = shallowRef('');
const inviteName = shallowRef('');
const pending = shallowRef(false);

async function submitLogin() {
  pending.value = true;
  try {
    await auth.login(email.value.trim(), password.value);
    const redirect = typeof route.query.redirect === 'string' ? route.query.redirect : '/';
    await router.push(redirect);
  } catch (e) {
    message.error(e instanceof Error ? e.message : '登录失败');
  } finally {
    pending.value = false;
  }
}

async function acceptInvite() {
  pending.value = true;
  try {
    await postJson(`/v2/invitations/${encodeURIComponent(inviteToken.value.trim())}/accept`, {
      displayName: inviteName.value.trim(),
      password: password.value,
    });
    message.success('邀请已接受，请使用新密码登录。');
    mode.value = 'login';
  } catch (e) {
    message.error(e instanceof Error ? e.message : '接受邀请失败');
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <div class="auth-page">
    <NCard class="auth-card" :title="mode === 'login' ? '登录 PinRAG 工作台' : '通过邀请加入工作空间'">
      <p class="auth-sub">本地账号与服务端会话认证；首个 owner 请通过 <code>pnpm run admin:bootstrap</code> 初始化。</p>
      <NForm v-if="mode === 'login'" @submit.prevent="submitLogin">
        <NFormItem label="邮箱">
          <NInput v-model:value="email" placeholder="owner@example.com" autocomplete="username" />
        </NFormItem>
        <NFormItem label="密码">
          <NInput v-model:value="password" type="password" placeholder="请输入密码" autocomplete="current-password" />
        </NFormItem>
        <div class="auth-actions">
          <NButton type="primary" block :loading="pending" attr-type="submit">登录</NButton>
          <NButton quaternary block @click="mode = 'invite'">我有邀请码</NButton>
        </div>
      </NForm>
      <NForm v-else @submit.prevent="acceptInvite">
        <NFormItem label="邀请令牌">
          <NInput v-model:value="inviteToken" placeholder="粘贴管理员生成的邀请令牌" />
        </NFormItem>
        <NFormItem label="显示名称">
          <NInput v-model:value="inviteName" placeholder="你的姓名" />
        </NFormItem>
        <NFormItem label="设置密码（至少 12 位）">
          <NInput v-model:value="password" type="password" placeholder="设置强密码" />
        </NFormItem>
        <div class="auth-actions">
          <NButton type="primary" block :loading="pending" attr-type="submit">接受邀请</NButton>
          <NButton quaternary block @click="mode = 'login'">返回登录</NButton>
        </div>
      </NForm>
    </NCard>
  </div>
</template>

<style scoped>
.auth-page {
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: #f4f6fb;
}
.auth-card {
  width: 100%;
  max-width: 420px;
}
.auth-sub {
  font-size: 13px;
  color: #64748b;
  margin-bottom: 16px;
}
.auth-actions {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
</style>
