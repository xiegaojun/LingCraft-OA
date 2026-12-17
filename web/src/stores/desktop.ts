import { computed, ref } from 'vue';
import { defineStore } from 'pinia';
import { fetchMyMenus } from '@/api/menus';
import type { MenuContentType, MenuItem } from '@/types/api';

/** 图标排序方式：默认按菜单排序值、按名称、按内容类型 */
export type SortMode = 'default' | 'name' | 'type';
/** 图标显示方式：大图标 / 小图标 / 列表 */
export type ViewMode = 'large' | 'small' | 'list';

/** 窗口参数：由视图运行时等入口打开主表单运行时窗口时携带（不持久化） */
export interface WindowParams {
  /** 编辑记录 id；null 表示新增 */
  recordId?: number | null;
  /** 按钮权限校验使用的菜单 id（打开视图运行时窗口的视图菜单 id）：表单运行时写操作时作为 X-Menu-Id 请求头 */
  permissionMenuId?: number | null;
}

/** 窗口状态（GLOSSARY: 窗口是桌面上承载菜单内容的容器，同一菜单最多只有一个窗口实例） */
export interface WindowState {
  menuId: number;
  x: number;
  y: number;
  width: number;
  height: number;
  maximized: boolean;
  minimized: boolean;
  zIndex: number;
  /** 刷新序号：递增时重新挂载窗口内容组件并重置其数据（不持久化） */
  reloadSeq: number;
  /** 窗口参数（仅视图运行时打开主表单窗口等场景使用；不持久化） */
  params?: WindowParams;
}

export interface WindowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 已打开窗口及其对应菜单（菜单已不存在的窗口不列出） */
export interface OpenWindowEntry {
  win: WindowState;
  menu: MenuItem;
}

interface PersistedWindow {
  menuId: number;
  x: number;
  y: number;
  width: number;
  height: number;
  maximized: boolean;
  minimized: boolean;
  zIndex: number;
}

interface PersistedDesktopState {
  version: 1;
  windows: PersistedWindow[];
  prefs: { sortBy: SortMode; viewMode: ViewMode };
}

export const WINDOW_MIN_WIDTH = 360;
export const WINDOW_MIN_HEIGHT = 240;
export const WINDOW_DEFAULT_WIDTH = 760;
export const WINDOW_DEFAULT_HEIGHT = 500;

const SORT_MODES: SortMode[] = ['default', 'name', 'type'];
const VIEW_MODES: ViewMode[] = ['large', 'small', 'list'];
const CONTENT_TYPE_ORDER: Record<MenuContentType, number> = {
  builtin: 0,
  external: 1,
  form: 2,
  view: 3,
  dashboard: 4,
};

/** 按用户持久化窗口与桌面偏好的 localStorage 键 */
export function desktopStorageKey(userId: number): string {
  return `lingcraft_oa_desktop_${userId}`;
}

/** 菜单在桌面/窗口中的稳定标识：内置菜单用 code，其余用 id */
export function menuKey(menu: Pick<MenuItem, 'id' | 'code'>): string {
  return menu.code ?? `menu-${menu.id}`;
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export const useDesktopStore = defineStore('desktop', () => {
  const menus = ref<MenuItem[]>([]);
  /** 虚拟菜单（非真实菜单项）：视图运行时打开的主表单运行时窗口使用，不显示在桌面图标中、不持久化 */
  const virtualMenus = ref<Record<number, MenuItem>>({});
  const windows = ref<WindowState[]>([]);
  const sortMode = ref<SortMode>('default');
  const viewMode = ref<ViewMode>('large');
  const currentUserId = ref<number | null>(null);
  let zCounter = 0;

  const storageKey = computed(() => (currentUserId.value === null ? null : desktopStorageKey(currentUserId.value)));

  function menuById(menuId: number): MenuItem | undefined {
    return menus.value.find((menu) => menu.id === menuId) ?? virtualMenus.value[menuId];
  }

  /** 桌面图标顺序：默认按菜单排序值升序；可按名称或内容类型排序 */
  const sortedMenus = computed<MenuItem[]>(() => {
    const list = [...menus.value];
    const bySortValue = (a: MenuItem, b: MenuItem) => a.sort - b.sort || a.id - b.id;
    if (sortMode.value === 'name') {
      list.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN') || bySortValue(a, b));
    } else if (sortMode.value === 'type') {
      list.sort(
        (a, b) =>
          (CONTENT_TYPE_ORDER[a.contentType] ?? 99) - (CONTENT_TYPE_ORDER[b.contentType] ?? 99) || bySortValue(a, b),
      );
    } else {
      list.sort(bySortValue);
    }
    return list;
  });

  /** 当前处于焦点（z-index 最高且未最小化）的窗口对应的菜单 id */
  const activeMenuId = computed<number | null>(() => {
    let active: WindowState | null = null;
    for (const win of windows.value) {
      if (win.minimized) continue;
      if (!active || win.zIndex > active.zIndex) active = win;
    }
    return active ? active.menuId : null;
  });

  /** 已打开窗口（过滤掉菜单已不存在的窗口），供窗口层与任务栏共用 */
  const openWindows = computed<OpenWindowEntry[]>(() =>
    windows.value
      .map((win) => ({ win, menu: menuById(win.menuId) }))
      .filter((entry): entry is OpenWindowEntry => Boolean(entry.menu)),
  );

  function persist(): void {
    const key = storageKey.value;
    if (!key) return;
    const realMenuIds = new Set(menus.value.map((menu) => menu.id));
    const state: PersistedDesktopState = {
      version: 1,
      // 仅持久化真实菜单窗口（虚拟表单运行时窗口不持久化）
      windows: windows.value
        .filter((win) => realMenuIds.has(win.menuId))
        .map(({ reloadSeq: _reloadSeq, params: _params, ...rest }) => rest),
      prefs: { sortBy: sortMode.value, viewMode: viewMode.value },
    };
    try {
      localStorage.setItem(key, JSON.stringify(state));
    } catch {
      // 存储不可用（隐私模式/配额满）时忽略，不影响当前会话使用
    }
  }

  function resetState(): void {
    menus.value = [];
    virtualMenus.value = {};
    windows.value = [];
    sortMode.value = 'default';
    viewMode.value = 'large';
    zCounter = 0;
  }

  function restoreFromStorage(): void {
    const key = storageKey.value;
    if (!key) return;
    let parsed: Partial<PersistedDesktopState> | null = null;
    try {
      const raw = localStorage.getItem(key);
      parsed = raw ? (JSON.parse(raw) as Partial<PersistedDesktopState>) : null;
    } catch {
      parsed = null;
    }
    if (!parsed) return;

    const prefs = parsed.prefs;
    if (prefs && SORT_MODES.includes(prefs.sortBy)) sortMode.value = prefs.sortBy;
    if (prefs && VIEW_MODES.includes(prefs.viewMode)) viewMode.value = prefs.viewMode;

    const validIds = new Set(menus.value.map((menu) => menu.id));
    const persistedWindows = Array.isArray(parsed.windows) ? parsed.windows : [];
    const restored: WindowState[] = [];
    for (const item of persistedWindows) {
      if (!item || !validIds.has(item.menuId) || restored.some((win) => win.menuId === item.menuId)) continue;
      restored.push({
        menuId: item.menuId,
        x: finiteNumber(item.x, 96),
        y: finiteNumber(item.y, 40),
        width: Math.max(WINDOW_MIN_WIDTH, finiteNumber(item.width, WINDOW_DEFAULT_WIDTH)),
        height: Math.max(WINDOW_MIN_HEIGHT, finiteNumber(item.height, WINDOW_DEFAULT_HEIGHT)),
        maximized: Boolean(item.maximized),
        minimized: Boolean(item.minimized),
        zIndex: finiteNumber(item.zIndex, 1),
        reloadSeq: 0,
      });
    }
    windows.value = restored;
    zCounter = restored.reduce((max, win) => Math.max(max, win.zIndex), 0);
  }

  function pruneWindows(): void {
    const validIds = new Set(menus.value.map((menu) => menu.id));
    // 虚拟表单运行时窗口随菜单刷新保留，直到用户关闭
    for (const key of Object.keys(virtualMenus.value)) {
      validIds.add(Number(key));
    }
    const kept = windows.value.filter((win) => validIds.has(win.menuId));
    if (kept.length !== windows.value.length) {
      windows.value = kept;
    }
  }

  async function reloadMenus(): Promise<void> {
    menus.value = await fetchMyMenus();
    pruneWindows();
  }

  /** 进入桌面：加载可见菜单并恢复该用户上次的窗口状态与桌面偏好 */
  async function initialize(userId: number): Promise<void> {
    currentUserId.value = userId;
    resetState();
    await reloadMenus();
    restoreFromStorage();
  }

  /** 桌面右键「刷新」：重新拉取可见菜单 */
  async function refreshDesktop(): Promise<void> {
    await reloadMenus();
    persist();
  }

  function bringToFront(win: WindowState): void {
    zCounter += 1;
    win.zIndex = zCounter;
  }

  /**
   * 打开菜单窗口：同一菜单单实例，已存在则聚焦（最小化时先恢复）。
   * params 可选（如流程中心「重新提交」携带 recordId 打开表单菜单窗口到编辑模式）：
   * 参数变化时递增刷新序号以重新挂载窗口内容。
   */
  function openMenu(menuId: number, params?: WindowParams): void {
    const menu = menuById(menuId);
    if (!menu) return;
    const existing = windows.value.find((win) => win.menuId === menuId);
    if (existing) {
      existing.minimized = false;
      if (params) {
        const previous = existing.params ?? {};
        const changed =
          (previous.recordId ?? null) !== (params.recordId ?? null) ||
          (previous.permissionMenuId ?? null) !== (params.permissionMenuId ?? null);
        existing.params = { ...params };
        if (changed) {
          existing.reloadSeq += 1;
        }
      }
      bringToFront(existing);
      persist();
      return;
    }
    const cascade = (windows.value.length % 6) * 28;
    const win: WindowState = {
      menuId,
      x: 96 + cascade,
      y: 40 + cascade,
      width: WINDOW_DEFAULT_WIDTH,
      height: WINDOW_DEFAULT_HEIGHT,
      maximized: false,
      minimized: false,
      zIndex: 0,
      reloadSeq: 0,
      ...(params ? { params: { ...params } } : {}),
    };
    bringToFront(win);
    windows.value.push(win);
    persist();
  }

  /** 聚焦窗口（置顶）：点击窗口、打开或任务栏切换时调用 */
  function focusWindow(menuId: number): void {
    const win = windows.value.find((item) => item.menuId === menuId);
    if (!win) return;
    bringToFront(win);
    persist();
  }

  /**
   * 打开主表单运行时窗口（视图运行时行操作 新增/编辑 调用）：同一表单复用同一个虚拟窗口。
   * - recordId 为 null 表示新增，为记录 id 表示编辑；
   * - permissionMenuId 为发起操作的视图菜单 id：表单运行时写记录时作为 X-Menu-Id 请求头做按钮权限校验；
   * - 已存在同一表单的虚拟窗口时更新参数并聚焦；参数变化会递增刷新序号以重新挂载窗口内容。
   */
  function openFormRuntime(formId: number, formName: string, params: WindowParams = {}): void {
    const virtualId = -formId;
    const virtualMenu: MenuItem = {
      id: virtualId,
      name: formName,
      icon: '📝',
      sort: 0,
      contentType: 'form',
      target: String(formId),
      targetName: formName,
      code: `form-runtime-${formId}`,
      isBuiltin: false,
    };
    virtualMenus.value[virtualId] = virtualMenu;
    const existing = windows.value.find((win) => win.menuId === virtualId);
    if (existing) {
      existing.minimized = false;
      const previous = existing.params ?? {};
      const changed =
        (previous.recordId ?? null) !== (params.recordId ?? null) ||
        (previous.permissionMenuId ?? null) !== (params.permissionMenuId ?? null);
      existing.params = { ...params };
      if (changed) {
        existing.reloadSeq += 1;
      }
      bringToFront(existing);
      persist();
      return;
    }
    const cascade = (windows.value.length % 6) * 28;
    const win: WindowState = {
      menuId: virtualId,
      x: 120 + cascade,
      y: 56 + cascade,
      width: WINDOW_DEFAULT_WIDTH,
      height: WINDOW_DEFAULT_HEIGHT,
      maximized: false,
      minimized: false,
      zIndex: 0,
      reloadSeq: 0,
      params: { ...params },
    };
    bringToFront(win);
    windows.value.push(win);
    persist();
  }

  /** 任务栏点击：最小化的窗口恢复显示并置顶；已显示的窗口仅置顶 */
  function clickTaskbarItem(menuId: number): void {
    const win = windows.value.find((item) => item.menuId === menuId);
    if (!win) return;
    win.minimized = false;
    bringToFront(win);
    persist();
  }

  function minimizeWindow(menuId: number): void {
    const win = windows.value.find((item) => item.menuId === menuId);
    if (!win || win.minimized) return;
    win.minimized = true;
    persist();
  }

  function toggleMaximize(menuId: number): void {
    const win = windows.value.find((item) => item.menuId === menuId);
    if (!win) return;
    win.maximized = !win.maximized;
    if (win.maximized) win.minimized = false;
    bringToFront(win);
    persist();
  }

  function closeWindow(menuId: number): void {
    const index = windows.value.findIndex((item) => item.menuId === menuId);
    if (index === -1) return;
    windows.value.splice(index, 1);
    persist();
  }

  /** 刷新窗口内容：递增刷新序号以重新挂载内容组件并重置其数据 */
  function refreshWindow(menuId: number): void {
    const win = windows.value.find((item) => item.menuId === menuId);
    if (!win) return;
    win.reloadSeq += 1;
  }

  /** 拖拽移动 / 缩放期间更新窗口位置与尺寸（只传需要变更的字段） */
  function updateWindowRect(menuId: number, rect: Partial<WindowRect>): void {
    const win = windows.value.find((item) => item.menuId === menuId);
    if (!win) return;
    if (rect.x !== undefined) win.x = rect.x;
    if (rect.y !== undefined) win.y = rect.y;
    if (rect.width !== undefined) win.width = Math.max(WINDOW_MIN_WIDTH, rect.width);
    if (rect.height !== undefined) win.height = Math.max(WINDOW_MIN_HEIGHT, rect.height);
  }

  function setSortMode(mode: SortMode): void {
    sortMode.value = mode;
    persist();
  }

  function setViewMode(mode: ViewMode): void {
    viewMode.value = mode;
    persist();
  }

  return {
    menus,
    windows,
    sortMode,
    viewMode,
    currentUserId,
    sortedMenus,
    activeMenuId,
    openWindows,
    menuById,
    initialize,
    refreshDesktop,
    reloadMenus,
    openMenu,
    openFormRuntime,
    focusWindow,
    clickTaskbarItem,
    minimizeWindow,
    toggleMaximize,
    closeWindow,
    refreshWindow,
    updateWindowRect,
    setSortMode,
    setViewMode,
    persist,
  };
});
