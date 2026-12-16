import { computed, ref } from 'vue';
import { defineStore } from 'pinia';
import * as authApi from '@/api/auth';
import { TOKEN_STORAGE_KEY } from '@/api/http';
import type { UserInfo } from '@/types/api';

export const useAuthStore = defineStore('auth', () => {
  const token = ref<string | null>(localStorage.getItem(TOKEN_STORAGE_KEY));
  const user = ref<UserInfo | null>(null);

  const isAuthenticated = computed(() => Boolean(token.value));

  function setToken(value: string | null): void {
    token.value = value;
    if (value) {
      localStorage.setItem(TOKEN_STORAGE_KEY, value);
    } else {
      localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  }

  async function login(username: string, password: string): Promise<void> {
    const result = await authApi.login(username, password);
    setToken(result.token);
    user.value = result.user;
  }

  async function loadCurrentUser(): Promise<UserInfo> {
    const current = await authApi.fetchCurrentUser();
    user.value = current;
    return current;
  }

  function clearAuth(): void {
    setToken(null);
    user.value = null;
  }

  async function logout(): Promise<void> {
    try {
      await authApi.logout();
    } catch {
      // 无状态 JWT：即使登出接口失败，也要清除本地令牌
    } finally {
      clearAuth();
    }
  }

  return {
    token,
    user,
    isAuthenticated,
    login,
    loadCurrentUser,
    clearAuth,
    logout,
  };
});
