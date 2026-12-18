import { ref } from 'vue';
import { defineStore } from 'pinia';
import * as settingsApi from '@/api/settings';
import type {
  DesktopPrefs,
  DesktopSortBy,
  DesktopViewMode,
  ThemeMode,
  UserSettings,
  UserSettingsPayload,
} from '@/types/api';

/** 用户偏好本地缓存键：登录前按缓存应用主题避免闪烁，登录后以服务端偏好为准并回写缓存 */
export const SETTINGS_STORAGE_KEY = 'lingcraft_oa_settings';

export const DEFAULT_SETTINGS: Readonly<UserSettings> = {
  theme: 'dark',
  desktopPrefs: { sortBy: 'default', viewMode: 'large' },
  todoWidgetEnabled: true,
};

const THEMES: readonly ThemeMode[] = ['dark', 'light'];
const SORT_MODES: readonly DesktopSortBy[] = ['default', 'name', 'type'];
const VIEW_MODES: readonly DesktopViewMode[] = ['large', 'small', 'list'];

function defaultSettings(): UserSettings {
  return {
    theme: DEFAULT_SETTINGS.theme,
    desktopPrefs: { ...DEFAULT_SETTINGS.desktopPrefs },
    todoWidgetEnabled: DEFAULT_SETTINGS.todoWidgetEnabled,
  };
}

/** 把任意来源（localStorage 缓存/接口响应）规范化为合法的用户偏好；缺省或非法字段回退默认值 */
export function normalizeSettings(input: unknown): UserSettings {
  const result = defaultSettings();
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return result;
  }
  const source = input as Record<string, unknown>;
  if (typeof source.theme === 'string' && (THEMES as readonly string[]).includes(source.theme)) {
    result.theme = source.theme as ThemeMode;
  }
  if (source.desktopPrefs && typeof source.desktopPrefs === 'object' && !Array.isArray(source.desktopPrefs)) {
    const prefs = source.desktopPrefs as Record<string, unknown>;
    if (typeof prefs.sortBy === 'string' && (SORT_MODES as readonly string[]).includes(prefs.sortBy)) {
      result.desktopPrefs.sortBy = prefs.sortBy as DesktopSortBy;
    }
    if (typeof prefs.viewMode === 'string' && (VIEW_MODES as readonly string[]).includes(prefs.viewMode)) {
      result.desktopPrefs.viewMode = prefs.viewMode as DesktopViewMode;
    }
  }
  if (typeof source.todoWidgetEnabled === 'boolean') {
    result.todoWidgetEnabled = source.todoWidgetEnabled;
  }
  return result;
}

/** 读取本地缓存的用户偏好（无缓存或存储不可用时返回默认值：深色主题/默认排序/大图标/待办浮窗开启） */
export function readCachedSettings(): UserSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    return raw ? normalizeSettings(JSON.parse(raw)) : defaultSettings();
  } catch {
    return defaultSettings();
  }
}

/** 回写本地缓存（存储不可用时忽略） */
export function writeCachedSettings(settings: UserSettings): void {
  try {
    localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({
        theme: settings.theme,
        desktopPrefs: { sortBy: settings.desktopPrefs.sortBy, viewMode: settings.desktopPrefs.viewMode },
        todoWidgetEnabled: settings.todoWidgetEnabled,
      }),
    );
  } catch {
    // 隐私模式/配额满时忽略，不影响当前会话
  }
}

/** 把主题应用到文档根元素：html.dark（深色「玄岩」）/ html.light（浅色），供 CSS 令牌选择器使用 */
export function applyThemeClass(theme: ThemeMode): void {
  const root = document.documentElement;
  root.classList.toggle('dark', theme === 'dark');
  root.classList.toggle('light', theme === 'light');
  root.dataset.theme = theme;
}

export const useSettingsStore = defineStore('settings', () => {
  const cached = readCachedSettings();
  const theme = ref<ThemeMode>(cached.theme);
  const desktopPrefs = ref<DesktopPrefs>({ ...cached.desktopPrefs });
  const todoWidgetEnabled = ref(cached.todoWidgetEnabled);
  /** 是否已从服务端加载过当前用户的偏好（登出后标记为未加载） */
  const loaded = ref(false);

  function snapshot(): UserSettings {
    return {
      theme: theme.value,
      desktopPrefs: { ...desktopPrefs.value },
      todoWidgetEnabled: todoWidgetEnabled.value,
    };
  }

  function apply(settings: UserSettings): void {
    theme.value = settings.theme;
    desktopPrefs.value = { ...settings.desktopPrefs };
    todoWidgetEnabled.value = settings.todoWidgetEnabled;
    writeCachedSettings(settings);
  }

  /** 从服务端拉取当前用户偏好，应用到状态并回写本地缓存（失败时抛出，保留当前缓存值） */
  async function loadSettings(): Promise<UserSettings> {
    const settings = await settingsApi.fetchSettings();
    apply(normalizeSettings(settings));
    loaded.value = true;
    return snapshot();
  }

  /** 进入桌面等场景确保已加载服务端偏好（未加载时尝试拉取，失败静默保留缓存） */
  async function ensureLoaded(): Promise<void> {
    if (loaded.value) return;
    try {
      await loadSettings();
    } catch {
      // 保留本地缓存值，不阻塞桌面加载
    }
  }

  /** 清除登录态后标记偏好需要重新从服务端加载（本地缓存仍保留用于登录页主题） */
  function markStale(): void {
    loaded.value = false;
  }

  /**
   * 乐观更新：先立即应用新值并写缓存（主题/桌面偏好即时生效），再持久化到服务端；
   * 服务端失败时回滚到之前的值并抛出错误。
   */
  async function update(payload: UserSettingsPayload): Promise<UserSettings> {
    const previous = snapshot();
    const optimistic: UserSettings = {
      theme: payload.theme ?? previous.theme,
      desktopPrefs: { ...previous.desktopPrefs, ...(payload.desktopPrefs ?? {}) },
      todoWidgetEnabled: payload.todoWidgetEnabled ?? previous.todoWidgetEnabled,
    };
    apply(optimistic);
    try {
      const saved = normalizeSettings(await settingsApi.updateSettings(payload));
      apply(saved);
      loaded.value = true;
      return snapshot();
    } catch (error) {
      apply(previous);
      throw error;
    }
  }

  function setTheme(value: ThemeMode): Promise<UserSettings> {
    return update({ theme: value });
  }

  function updateDesktopPrefs(prefs: Partial<DesktopPrefs>): Promise<UserSettings> {
    return update({ desktopPrefs: prefs });
  }

  function setTodoWidgetEnabled(value: boolean): Promise<UserSettings> {
    return update({ todoWidgetEnabled: value });
  }

  return {
    theme,
    desktopPrefs,
    todoWidgetEnabled,
    loaded,
    loadSettings,
    ensureLoaded,
    markStale,
    update,
    setTheme,
    updateDesktopPrefs,
    setTodoWidgetEnabled,
  };
});
