import { ref } from 'vue';
import { defineStore } from 'pinia';
import VxeUITable from 'vxe-table';
import * as settingsApi from '@/api/settings';
import { normalizeMenuIconType } from '@/utils/menu-icons';
import type {
  DesktopGroup,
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
  desktopPrefs: { sortBy: 'default', viewMode: 'large', groups: [], customOrder: [] },
  todoWidgetEnabled: true,
};

const THEMES: readonly ThemeMode[] = ['dark', 'light'];
const SORT_MODES: readonly DesktopSortBy[] = ['default', 'custom', 'name', 'type'];
const VIEW_MODES: readonly DesktopViewMode[] = ['large', 'small'];
const CUSTOM_ORDER_KEY_PATTERN = /^(?:menu:[1-9][0-9]{0,14}|group:[A-Za-z0-9_-]{1,64})$/;

function defaultSettings(): UserSettings {
  return {
    theme: DEFAULT_SETTINGS.theme,
    desktopPrefs: {
      sortBy: DEFAULT_SETTINGS.desktopPrefs.sortBy,
      viewMode: DEFAULT_SETTINGS.desktopPrefs.viewMode,
      groups: [],
      customOrder: [],
    },
    todoWidgetEnabled: DEFAULT_SETTINGS.todoWidgetEnabled,
  };
}

/** 克隆桌面分组（深拷贝 menuIds），避免状态共享被外部修改 */
export function cloneDesktopGroup(group: DesktopGroup): DesktopGroup {
  return { ...group, menuIds: [...group.menuIds] };
}

/** 克隆桌面偏好（深拷贝分组列表与手动排序数组） */
export function cloneDesktopPrefs(prefs: DesktopPrefs): DesktopPrefs {
  return {
    sortBy: prefs.sortBy,
    viewMode: prefs.viewMode,
    groups: prefs.groups.map(cloneDesktopGroup),
    customOrder: [...(prefs.customOrder ?? [])],
  };
}

/** 规范化手动排序 key 列表：过滤非法格式并去重（来源：localStorage 缓存或接口响应） */
export function normalizeCustomOrder(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of input) {
    if (typeof item !== 'string' || !CUSTOM_ORDER_KEY_PATTERN.test(item) || seen.has(item)) continue;
    seen.add(item);
    result.push(item);
    if (result.length >= 500) break;
  }
  return result;
}

/** 规范化桌面分组列表（来源：localStorage 缓存 / 接口响应）：跳过非法条目，标识与菜单归属去重 */
export function normalizeDesktopGroups(input: unknown): DesktopGroup[] {
  if (!Array.isArray(input)) {
    return [];
  }
  const groups: DesktopGroup[] = [];
  const ids = new Set<string>();
  const claimedMenuIds = new Set<number>();
  for (const item of input) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const source = item as Record<string, unknown>;
    const id = typeof source.id === 'string' ? source.id.trim() : '';
    const name = typeof source.name === 'string' ? source.name.trim() : '';
    const icon = typeof source.icon === 'string' ? source.icon.trim() : '';
    const sort = typeof source.sort === 'number' && Number.isInteger(source.sort) ? source.sort : 0;
    if (!id || !name || !icon || ids.has(id)) continue;
    const menuIds: number[] = [];
    if (Array.isArray(source.menuIds)) {
      for (const value of source.menuIds) {
        if (
          typeof value === 'number' &&
          Number.isInteger(value) &&
          value > 0 &&
          !claimedMenuIds.has(value) &&
          !menuIds.includes(value)
        ) {
          menuIds.push(value);
        }
      }
    }
    ids.add(id);
    for (const menuId of menuIds) claimedMenuIds.add(menuId);
    groups.push({ id, name, icon, iconType: normalizeMenuIconType(source.iconType), sort, menuIds });
  }
  return groups;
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
    result.desktopPrefs.groups = normalizeDesktopGroups(prefs.groups);
    result.desktopPrefs.customOrder = normalizeCustomOrder(prefs.customOrder);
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
        desktopPrefs: cloneDesktopPrefs(settings.desktopPrefs),
        todoWidgetEnabled: settings.todoWidgetEnabled,
      }),
    );
  } catch {
    // 隐私模式/配额满时忽略，不影响当前会话
  }
}

/** vxe 官方主题接缝（@vxe-ui/core 的 setTheme 经 vxe-table 重导出；其类型未声明该导出，这里窄化封装） */
const vxeSetTheme = (VxeUITable as unknown as { setTheme: (theme: 'dark' | 'default') => unknown }).setTheme;

/** 把主题应用到文档根元素：html.dark（深色「玄岩」）/ html.light（浅色），供 CSS 令牌选择器使用；
 * 同时同步 vxe 官方主题（html[data-vxe-ui-theme]），使已渲染的 VXE 表格/分页随主题即时换肤 */
export function applyThemeClass(theme: ThemeMode): void {
  const root = document.documentElement;
  root.classList.toggle('dark', theme === 'dark');
  root.classList.toggle('light', theme === 'light');
  root.dataset.theme = theme;
  vxeSetTheme(theme === 'dark' ? 'dark' : 'default');
}

export const useSettingsStore = defineStore('settings', () => {
  const cached = readCachedSettings();
  const theme = ref<ThemeMode>(cached.theme);
  const desktopPrefs = ref<DesktopPrefs>(cloneDesktopPrefs(cached.desktopPrefs));
  const todoWidgetEnabled = ref(cached.todoWidgetEnabled);
  /** 是否已从服务端加载过当前用户的偏好（登出后标记为未加载） */
  const loaded = ref(false);

  function snapshot(): UserSettings {
    return {
      theme: theme.value,
      desktopPrefs: cloneDesktopPrefs(desktopPrefs.value),
      todoWidgetEnabled: todoWidgetEnabled.value,
    };
  }

  function apply(settings: UserSettings): void {
    theme.value = settings.theme;
    desktopPrefs.value = cloneDesktopPrefs(settings.desktopPrefs);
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
    const nextPrefs = payload.desktopPrefs ?? {};
    const optimistic: UserSettings = {
      theme: payload.theme ?? previous.theme,
      desktopPrefs: cloneDesktopPrefs({
        sortBy: nextPrefs.sortBy ?? previous.desktopPrefs.sortBy,
        viewMode: nextPrefs.viewMode ?? previous.desktopPrefs.viewMode,
        groups: nextPrefs.groups ?? previous.desktopPrefs.groups,
        customOrder: nextPrefs.customOrder ?? previous.desktopPrefs.customOrder,
      }),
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
