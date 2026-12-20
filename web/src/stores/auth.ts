import { computed, ref } from 'vue';
import { defineStore } from 'pinia';
import * as authApi from '@/api/auth';
import { TOKEN_STORAGE_KEY } from '@/api/http';
import { useSettingsStore } from '@/stores/settings';
import { useTodoWidgetStore } from '@/stores/todoWidget';
import { menuButtonCode } from '@/utils/button';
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
    // 登录后拉取当前用户的服务端偏好（主题/桌面偏好/待办浮窗开关）并写入本地缓存
    const settings = useSettingsStore();
    try {
      await settings.loadSettings();
    } catch {
      settings.markStale();
    }
  }

  async function loadCurrentUser(): Promise<UserInfo> {
    const current = await authApi.fetchCurrentUser();
    user.value = current;
    return current;
  }

  function clearAuth(): void {
    setToken(null);
    user.value = null;
    // 偏好本地缓存保留（登录页按缓存主题展示），下次登录时重新从服务端拉取
    useSettingsStore().markStale();
    // 清空待办浮窗数据并停止轮询，避免退出/切换用户后残留他人待办
    useTodoWidgetStore().reset();
  }

  /** 是否拥有某按钮权限码（内置超管 admin 始终为真） */
  function hasButton(code: string): boolean {
    if (!user.value) {
      return false;
    }
    return user.value.isSuperAdmin || user.value.buttonCodes.includes(code);
  }

  /** 是否拥有某内置应用固定按钮权限（按菜单 id 与动作键拼装 `menu:<menuId>:<动作键>`；admin 始终为真） */
  function hasMenuButton(menuId: number, action: string): boolean {
    return hasButton(menuButtonCode(menuId, action));
  }

  /** 是否拥有某内置菜单（按稳定 code）的菜单权限（内置超管 admin 始终为真） */
  function hasMenuCode(code: string): boolean {
    if (!user.value) {
      return false;
    }
    return user.value.isSuperAdmin || user.value.menuCodes.includes(code);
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
    hasButton,
    hasMenuButton,
    hasMenuCode,
    login,
    loadCurrentUser,
    clearAuth,
    logout,
  };
});
