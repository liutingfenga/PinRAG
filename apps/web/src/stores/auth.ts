import { computed, ref, shallowRef } from 'vue';
import { defineStore } from 'pinia';
import { getAuthMe, getSystemStatusV2, postJson, setCsrfToken } from '../api/pinrag';
import type { SystemStatusV2, UserProfile, WorkspaceSummary } from '../types/workbench';
import { demoSystemStatus, demoUser, demoWorkspace, isDemoMode } from '../demo/data';

export const useAuthStore = defineStore('auth', () => {
  const user = ref<UserProfile | null>(null);
  const workspaces = ref<WorkspaceSummary[]>([]);
  const activeWorkspaceId = shallowRef<string>('');
  const systemStatus = ref<SystemStatusV2 | null>(null);
  const initialized = shallowRef(false);
  const loading = shallowRef(false);
  const authError = shallowRef<string | null>(null);

  const isAuthenticated = computed(() => user.value !== null);
  const activeWorkspace = computed(
    () => workspaces.value.find((w) => w.id === activeWorkspaceId.value) ?? workspaces.value[0] ?? null,
  );
  const activeRole = computed(() => activeWorkspace.value?.role ?? 'viewer');

  async function loadSession() {
    loading.value = true;
    authError.value = null;
    if (isDemoMode()) {
      user.value = { ...demoUser };
      workspaces.value = [{ ...demoWorkspace }];
      activeWorkspaceId.value = demoWorkspace.id;
      systemStatus.value = { ...demoSystemStatus };
      loading.value = false;
      initialized.value = true;
      return;
    }
    try {
      const [me, status] = await Promise.allSettled([getAuthMe(), getSystemStatusV2()]);
      if (status.status === 'fulfilled') {
        systemStatus.value = status.value;
      } else {
        systemStatus.value = null;
      }
      if (me.status === 'fulfilled') {
        user.value = me.value.user;
        workspaces.value = me.value.workspaces;
        setCsrfToken(me.value.csrfToken);
        if (!activeWorkspaceId.value && me.value.workspaces.length) {
          activeWorkspaceId.value = me.value.workspaces[0].id;
        }
      } else {
        user.value = null;
        workspaces.value = [];
        setCsrfToken(null);
      }
    } finally {
      loading.value = false;
      initialized.value = true;
    }
  }

  async function login(email: string, password: string) {
    loading.value = true;
    authError.value = null;
    if (isDemoMode()) {
      await loadSession();
      return;
    }
    try {
      const res = await postJson<{ user: UserProfile; csrfToken: string }>('/v2/auth/login', {
        email,
        password,
      });
      setCsrfToken(res.csrfToken);
      await loadSession();
    } catch (e) {
      authError.value = e instanceof Error ? e.message : '登录失败';
      throw e;
    } finally {
      loading.value = false;
    }
  }

  async function logout() {
    await postJson('/v2/auth/logout').catch(() => undefined);
    user.value = null;
    workspaces.value = [];
    activeWorkspaceId.value = '';
    setCsrfToken(null);
  }

  function setActiveWorkspace(id: string) {
    activeWorkspaceId.value = id;
  }

  async function refreshStatus() {
    try {
      systemStatus.value = await getSystemStatusV2();
    } catch {
      systemStatus.value = null;
    }
  }

  return {
    user,
    workspaces,
    activeWorkspaceId,
    systemStatus,
    initialized,
    loading,
    authError,
    isAuthenticated,
    activeWorkspace,
    activeRole,
    loadSession,
    login,
    logout,
    setActiveWorkspace,
    refreshStatus,
  };
});
