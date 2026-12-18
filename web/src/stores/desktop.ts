import { computed, ref } from 'vue';
import { defineStore } from 'pinia';
import { fetchMyMenus } from '@/api/menus';
import { useSettingsStore } from '@/stores/settings';
import type { DesktopSortBy, DesktopViewMode, MenuContentType, MenuItem } from '@/types/api';

/** 图标排序方式：默认按菜单排序值、按名称、按内容类型（存于服务端用户设置的 desktopPrefs.sortBy） */
export type SortMode = DesktopSortBy;
/** 图标显示方式：大图标 / 小图标 / 列表（存于服务端用户设置的 desktopPrefs.viewMode） */
export type ViewMode = DesktopViewMode;

/** 窗口参数：由视图运行时等入口打开主表单运行时窗口时携带（不持久化） */
export interface WindowParams {
  /** 编辑记录 id；null 表示新增 */
  recordId?: number | null;
  /** 按钮权限校验使用的菜单 id（打开视图运行时窗口的视图菜单 id）：表单运行时写操作时作为 X-Menu-Id 请求头 */
  permissionMenuId?: number | null;
}

/** 标签页类型：root 为窗口主页（不可关闭），其余为窗口内跳转创建的子标签 */
export type WindowTabKind =
  'root' | 'form' | 'form-designer' | 'view-designer' | 'dashboard-designer' | 'flow-designer';

/** 设计器类子标签类型 */
export type DesignerTabKind = Exclude<WindowTabKind, 'root' | 'form'>;

/** 窗口内标签页（不持久化）：根标签=窗口主页，子标签携带上下文（recordId、permissionMenuId、目标表单/编辑对象等） */
export interface WindowTab {
  /** 标签唯一 id（根标签固定为 ROOT_TAB_ID） */
  id: string;
  kind: WindowTabKind;
  title: string;
  /** 子标签去重键：相同上下文复用已有子标签 */
  key?: string;
  /** 表单子标签承载的合成表单菜单（取代虚拟表单窗口） */
  menu?: MenuItem;
  /** 表单子标签参数（recordId 编辑回填、permissionMenuId 按标签携带 X-Menu-Id 上下文） */
  params?: WindowParams;
  /** 设计器子标签：编辑对象 id（null 为新建） */
  targetId?: number | null;
  /** 设计器子标签：编辑对象快照（表单/视图/看板/流程定义） */
  data?: unknown;
}

/** 标签上下文内的保存完成事件（取代全局 window 事件） */
export interface TabSavedDetail {
  tabId: string;
  kind: WindowTabKind;
  formId?: number | null;
  recordId?: number | null;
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
  /** 窗口参数（根标签参数；不持久化） */
  params?: WindowParams;
  /** 窗口内标签页（第一个为根标签；不持久化） */
  tabs: WindowTab[];
  /** 当前激活标签 id */
  activeTabId: string;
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
  width: number;
  height: number;
  maximized: boolean;
  zIndex: number;
}

interface PersistedDesktopState {
  version: number;
  /** 已打开窗口集合（含当前宽高与最大化状态） */
  windows: PersistedWindow[];
  /** 按窗口（菜单 id）记住的最近宽高与最大化状态：关闭窗口后保留，重开时沿用 */
  savedWindows?: Record<string, PersistedWindowMetrics>;
}

interface PersistedWindowMetrics {
  width: number;
  height: number;
  maximized: boolean;
}

interface SessionPosition {
  x: number;
  y: number;
}

interface PersistedSessionState {
  version: 1;
  /** 窗口菜单位置（仅随页面会话保留：刷新保留、关窗清除、浏览器重启不保留） */
  positions: Record<string, SessionPosition>;
}

export const WINDOW_MIN_WIDTH = 360;
export const WINDOW_MIN_HEIGHT = 240;
export const WINDOW_DEFAULT_WIDTH = 1000;
export const WINDOW_DEFAULT_HEIGHT = 600;
/** 根标签固定 id（窗口主页，不可关闭） */
export const ROOT_TAB_ID = 'root';

const DESIGNER_TAB_LABELS: Record<DesignerTabKind, string> = {
  'form-designer': '表单',
  'view-designer': '视图',
  'dashboard-designer': '看板',
  'flow-designer': '流程',
};

const CONTENT_TYPE_ORDER: Record<MenuContentType, number> = {
  builtin: 0,
  external: 1,
  form: 2,
  view: 3,
  dashboard: 4,
};

/** 按用户持久化窗口状态的 localStorage 键 */
export function desktopStorageKey(userId: number): string {
  return `lingcraft_oa_desktop_${userId}`;
}

/** 按用户保存窗口位置（仅页面会话）的 sessionStorage 键 */
export function desktopSessionStorageKey(userId: number): string {
  return `lingcraft_oa_desktop_session_${userId}`;
}

/** 菜单在桌面/窗口中的稳定标识：内置菜单用 code，其余用 id */
export function menuKey(menu: Pick<MenuItem, 'id' | 'code'>): string {
  return menu.code ?? `menu-${menu.id}`;
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function viewportSize(): { width: number; height: number } {
  if (typeof window === 'undefined') {
    return { width: WINDOW_DEFAULT_WIDTH, height: WINDOW_DEFAULT_HEIGHT };
  }
  return { width: window.innerWidth, height: window.innerHeight };
}

/** 夹紧窗口尺寸到视口内（不小于最小尺寸） */
function clampWindowSize(width: number, height: number): { width: number; height: number } {
  const viewport = viewportSize();
  return {
    width: Math.max(WINDOW_MIN_WIDTH, Math.min(width, viewport.width)),
    height: Math.max(WINDOW_MIN_HEIGHT, Math.min(height, viewport.height)),
  };
}

/** 无保存尺寸时的默认窗口尺寸：1000×600，超出视口时夹紧（不小于最小尺寸） */
function defaultWindowSize(): { width: number; height: number } {
  return clampWindowSize(WINDOW_DEFAULT_WIDTH, WINDOW_DEFAULT_HEIGHT);
}

/** 默认位置：视口居中 + 窗口层叠偏移（slot 为已打开窗口数），并夹紧保证标题栏可见 */
function defaultWindowPosition(width: number, height: number, slot: number): { x: number; y: number } {
  const viewport = viewportSize();
  const cascade = (slot % 6) * 28;
  const x = Math.round((viewport.width - width) / 2) + cascade;
  const y = Math.round((viewport.height - height) / 2) + cascade;
  return {
    x: Math.min(Math.max(0, x), Math.max(0, viewport.width - 96)),
    y: Math.min(Math.max(0, y), Math.max(0, viewport.height - 40)),
  };
}

export const useDesktopStore = defineStore('desktop', () => {
  const settings = useSettingsStore();
  const menus = ref<MenuItem[]>([]);
  /** 虚拟菜单（非真实菜单项）：视图运行时打开的主表单运行时窗口使用，不显示在桌面图标中、不持久化 */
  const virtualMenus = ref<Record<number, MenuItem>>({});
  const windows = ref<WindowState[]>([]);
  /** 各窗口（菜单 id）最近宽高与最大化状态：关闭窗口后仍保留，重开沿用（按用户持久化） */
  const savedMetrics = new Map<number, PersistedWindowMetrics>();
  /** 桌面偏好统一存于服务端用户设置（经 settings store 读写与本地缓存）；桌面图标直接使用 */
  const sortMode = computed<SortMode>(() => settings.desktopPrefs.sortBy);
  const viewMode = computed<ViewMode>(() => settings.desktopPrefs.viewMode);
  const currentUserId = ref<number | null>(null);
  let zCounter = 0;
  let tabCounter = 0;
  /** 标签上下文内的保存事件监听：按窗口菜单 id 隔离（同一窗口内的父列表据此刷新） */
  const tabSavedListeners = new Map<number, Set<(detail: TabSavedDetail) => void>>();

  const storageKey = computed(() => (currentUserId.value === null ? null : desktopStorageKey(currentUserId.value)));
  const sessionStorageKey = computed(() =>
    currentUserId.value === null ? null : desktopSessionStorageKey(currentUserId.value),
  );

  function readSessionPositions(): Record<string, SessionPosition> {
    const key = sessionStorageKey.value;
    if (!key || typeof sessionStorage === 'undefined') return {};
    try {
      const raw = sessionStorage.getItem(key);
      if (!raw) return {};
      const parsed = JSON.parse(raw) as Partial<PersistedSessionState>;
      const positions = parsed.positions;
      if (!positions || typeof positions !== 'object') return {};
      const result: Record<string, SessionPosition> = {};
      for (const [menuId, value] of Object.entries(positions)) {
        if (
          value &&
          typeof value === 'object' &&
          typeof value.x === 'number' &&
          Number.isFinite(value.x) &&
          typeof value.y === 'number' &&
          Number.isFinite(value.y)
        ) {
          result[menuId] = { x: value.x, y: value.y };
        }
      }
      return result;
    } catch {
      return {};
    }
  }

  function writeSessionPositions(): void {
    const key = sessionStorageKey.value;
    if (!key || typeof sessionStorage === 'undefined') return;
    const positions: Record<string, SessionPosition> = {};
    for (const win of windows.value) {
      positions[String(win.menuId)] = { x: win.x, y: win.y };
    }
    const state: PersistedSessionState = { version: 1, positions };
    try {
      sessionStorage.setItem(key, JSON.stringify(state));
    } catch {
      // 会话存储不可用时忽略，不影响当前页面内使用
    }
  }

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
    for (const win of windows.value) {
      if (realMenuIds.has(win.menuId)) {
        savedMetrics.set(win.menuId, { width: win.width, height: win.height, maximized: win.maximized });
      }
    }
    for (const menuId of [...savedMetrics.keys()]) {
      if (!realMenuIds.has(menuId)) savedMetrics.delete(menuId);
    }
    const savedWindows: Record<string, PersistedWindowMetrics> = {};
    for (const [menuId, metrics] of savedMetrics) {
      savedWindows[String(menuId)] = metrics;
    }
    const state: PersistedDesktopState = {
      version: 2,
      // 仅持久化真实菜单窗口（虚拟表单运行时窗口不持久化）；x/y 与 minimized 不持久化
      windows: windows.value
        .filter((win) => realMenuIds.has(win.menuId))
        .map((win) => ({
          menuId: win.menuId,
          width: win.width,
          height: win.height,
          maximized: win.maximized,
          zIndex: win.zIndex,
        })),
      savedWindows,
    };
    try {
      localStorage.setItem(key, JSON.stringify(state));
    } catch {
      // 存储不可用（隐私模式/配额满）时忽略，不影响当前会话使用
    }
    // x/y 仅随页面会话保留：所有已打开窗口写入；关闭窗口后的下一次 persist 自动清除其位置
    writeSessionPositions();
  }

  function resetState(): void {
    menus.value = [];
    virtualMenus.value = {};
    windows.value = [];
    savedMetrics.clear();
    tabCounter = 0;
    zCounter = 0;
  }

  function restoreFromStorage(): void {
    const key = storageKey.value;
    if (!key) return;
    let parsed: Partial<PersistedDesktopState> | null;
    try {
      const raw = localStorage.getItem(key);
      parsed = raw ? (JSON.parse(raw) as Partial<PersistedDesktopState>) : null;
    } catch {
      parsed = null;
    }
    if (!parsed) return;

    const sessionPositions = readSessionPositions();
    const defaults = defaultWindowSize();
    const validIds = new Set(menus.value.map((menu) => menu.id));
    const persistedWindows = Array.isArray(parsed.windows) ? parsed.windows : [];
    // 旧版本没有 savedWindows：以当前打开窗口的宽高/最大化作为其记忆值
    const persistedMetrics = parsed.savedWindows && typeof parsed.savedWindows === 'object' ? parsed.savedWindows : {};
    savedMetrics.clear();
    for (const [menuIdText, metrics] of Object.entries(persistedMetrics)) {
      const menuId = Number(menuIdText);
      if (!Number.isInteger(menuId) || !metrics || typeof metrics !== 'object') continue;
      savedMetrics.set(menuId, {
        width: Math.max(WINDOW_MIN_WIDTH, finiteNumber(metrics.width, defaults.width)),
        height: Math.max(WINDOW_MIN_HEIGHT, finiteNumber(metrics.height, defaults.height)),
        maximized: Boolean(metrics.maximized),
      });
    }
    const restored: WindowState[] = [];
    for (const item of persistedWindows) {
      if (!item || !validIds.has(item.menuId) || restored.some((win) => win.menuId === item.menuId)) continue;
      const width = Math.max(WINDOW_MIN_WIDTH, finiteNumber(item.width, defaults.width));
      const height = Math.max(WINDOW_MIN_HEIGHT, finiteNumber(item.height, defaults.height));
      const size = clampWindowSize(width, height);
      const maximized = Boolean(item.maximized);
      savedMetrics.set(item.menuId, { width, height, maximized });
      // 旧版本持久化数据中的 x/y 一律忽略：仅沿用当前页面会话位置，否则按居中 + 层叠偏移放置
      const position =
        sessionPositions[String(item.menuId)] ?? defaultWindowPosition(size.width, size.height, restored.length);
      restored.push({
        menuId: item.menuId,
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
        maximized,
        // minimized 不持久化：重启/刷新后还原为非最小化
        minimized: false,
        zIndex: finiteNumber(item.zIndex, 1),
        reloadSeq: 0,
        tabs: [createRootTab(item.menuId)],
        activeTabId: ROOT_TAB_ID,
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

  /** 进入桌面：确保已加载服务端用户偏好（排序/显示方式），再加载可见菜单并恢复该用户上次的窗口状态 */
  async function initialize(userId: number): Promise<void> {
    currentUserId.value = userId;
    resetState();
    await settings.ensureLoaded();
    await reloadMenus();
    restoreFromStorage();
  }

  /** 桌面右键「刷新」：重新拉取可见菜单 */
  async function refreshDesktop(): Promise<void> {
    await reloadMenus();
    persist();
  }

  function createRootTab(menuId: number): WindowTab {
    return { id: ROOT_TAB_ID, kind: 'root', title: menuById(menuId)?.name ?? '' };
  }

  /** 子标签入栈：同去重键复用已有子标签并激活；否则新建并激活 */
  function pushTab(win: WindowState, input: Omit<WindowTab, 'id'>): WindowTab {
    if (input.key) {
      const existing = win.tabs.find((tab) => tab.kind !== 'root' && tab.key === input.key);
      if (existing) {
        win.activeTabId = existing.id;
        return existing;
      }
    }
    tabCounter += 1;
    const tab: WindowTab = { ...input, id: `tab-${tabCounter}` };
    win.tabs.push(tab);
    win.activeTabId = tab.id;
    return tab;
  }

  function bringToFront(win: WindowState): void {
    zCounter += 1;
    win.zIndex = zCounter;
  }

  /**
   * 打开或聚焦窗口（openMenu / openFormRuntime 共用）：
   * 同一 menuId 单实例：已存在则取消最小化，params 存在时更新参数（recordId / permissionMenuId 变化递增刷新序号以重新挂载内容）并置顶；
   * 否则按默认尺寸（1000×600，超出视口夹紧）创建新窗口并置顶：位置优先沿用当前页面会话位置，否则居中 + 层叠偏移。
   * params 为 undefined 时不记录参数。
   */
  function openWindow(menuId: number, params: WindowParams | undefined): void {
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
          existing.tabs = [createRootTab(existing.menuId)];
          existing.activeTabId = ROOT_TAB_ID;
          existing.reloadSeq += 1;
        }
      }
      bringToFront(existing);
      persist();
      return;
    }
    const saved = savedMetrics.get(menuId);
    const size = saved ? clampWindowSize(saved.width, saved.height) : defaultWindowSize();
    const sessionPosition = readSessionPositions()[String(menuId)];
    const position = sessionPosition ?? defaultWindowPosition(size.width, size.height, windows.value.length);
    const win: WindowState = {
      menuId,
      x: position.x,
      y: position.y,
      width: size.width,
      height: size.height,
      maximized: saved ? saved.maximized : false,
      minimized: false,
      zIndex: 0,
      reloadSeq: 0,
      ...(params ? { params: { ...params } } : {}),
      tabs: [createRootTab(menuId)],
      activeTabId: ROOT_TAB_ID,
    };
    bringToFront(win);
    windows.value.push(win);
    persist();
  }

  /**
   * 打开菜单窗口：同一菜单单实例，已存在则聚焦（最小化时先恢复）。
   * params 可选（如流程中心「重新提交」携带 recordId 打开表单菜单窗口到编辑模式）：
   * 参数变化时递增刷新序号以重新挂载窗口内容。
   */
  function openMenu(menuId: number, params?: WindowParams): void {
    const menu = menuById(menuId);
    if (!menu) return;
    openWindow(menuId, params);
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
      iconType: 'text',
      sort: 0,
      contentType: 'form',
      target: String(formId),
      targetName: formName,
      code: `form-runtime-${formId}`,
      isBuiltin: false,
    };
    virtualMenus.value[virtualId] = virtualMenu;
    openWindow(virtualId, params);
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
    // 关闭窗口：记住关闭时的宽高/最大化供重开沿用，但清除页面会话位置（重开按居中 + 层叠偏移）
    const [closed] = windows.value.splice(index, 1);
    savedMetrics.set(closed.menuId, {
      width: closed.width,
      height: closed.height,
      maximized: closed.maximized,
    });
    persist();
  }

  /** 刷新窗口内容：清空子标签回到根标签，并递增刷新序号以重新挂载根标签内容组件 */
  function refreshWindow(menuId: number): void {
    const win = windows.value.find((item) => item.menuId === menuId);
    if (!win) return;
    win.tabs = [createRootTab(menuId)];
    win.activeTabId = ROOT_TAB_ID;
    win.reloadSeq += 1;
  }

  /** 切换窗口内标签页（保持各标签组件状态） */
  function activateTab(menuId: number, tabId: string): void {
    const win = windows.value.find((item) => item.menuId === menuId);
    if (!win || !win.tabs.some((tab) => tab.id === tabId)) return;
    win.activeTabId = tabId;
  }

  /** 关闭子标签（根标签不可关闭）；关闭当前激活标签后回到其左侧标签或根标签 */
  function closeTab(menuId: number, tabId: string): void {
    const win = windows.value.find((item) => item.menuId === menuId);
    if (!win) return;
    const index = win.tabs.findIndex((tab) => tab.id === tabId);
    if (index <= 0) return;
    win.tabs.splice(index, 1);
    if (win.activeTabId === tabId) {
      const next = win.tabs[Math.min(index, win.tabs.length - 1)] ?? win.tabs[0];
      win.activeTabId = next.id;
    }
  }

  /**
   * 在窗口内打开表单运行时子标签（取代虚拟表单窗口）：
   * - 同一表单同一上下文（recordId / permissionMenuId）复用已有子标签；
   * - 合成表单菜单 id 为负（不显示为桌面图标、不持久化），写记录 X-Menu-Id 由 permissionMenuId 携带。
   */
  function openFormTab(menuId: number, formId: number, formName: string, params: WindowParams = {}): void {
    const win = windows.value.find((item) => item.menuId === menuId);
    if (!win) return;
    const tabMenu: MenuItem = {
      id: -formId,
      name: formName,
      icon: '📝',
      iconType: 'text',
      sort: 0,
      contentType: 'form',
      target: String(formId),
      targetName: formName,
      code: `form-runtime-${formId}`,
      isBuiltin: false,
    };
    const editing = typeof params.recordId === 'number' && params.recordId > 0;
    pushTab(win, {
      kind: 'form',
      title: editing ? `编辑：${formName}` : `新增：${formName}`,
      key: `form:${formId}:${params.recordId ?? 'new'}:${params.permissionMenuId ?? ''}`,
      menu: tabMenu,
      params: { ...params },
    });
  }

  /** 在窗口内打开设计器子标签（管理页新建/编辑设计器）：同一编辑对象复用已有子标签 */
  function openDesignerTab(
    menuId: number,
    kind: DesignerTabKind,
    options: { targetId?: number | null; name?: string; data?: unknown } = {},
  ): void {
    const win = windows.value.find((item) => item.menuId === menuId);
    if (!win) return;
    const targetId = options.targetId ?? null;
    const label = DESIGNER_TAB_LABELS[kind];
    pushTab(win, {
      kind,
      title: targetId !== null ? `编辑${label}：${options.name ?? `#${targetId}`}` : `新建${label}`,
      key: `${kind}:${targetId ?? 'new'}`,
      targetId,
      data: options.data ?? null,
    });
  }

  /** 订阅窗口标签上下文内的保存完成事件（返回取消订阅函数） */
  function onTabSaved(menuId: number, handler: (detail: TabSavedDetail) => void): () => void {
    let listeners = tabSavedListeners.get(menuId);
    if (!listeners) {
      listeners = new Set();
      tabSavedListeners.set(menuId, listeners);
    }
    listeners.add(handler);
    return () => {
      listeners.delete(handler);
      if (listeners.size === 0) tabSavedListeners.delete(menuId);
    };
  }

  /**
   * 子标签保存/提交完成：自动关闭该子标签（根标签不关闭），并在标签上下文内通知同窗口的父列表刷新。
   */
  function completeTab(
    menuId: number,
    tabId: string,
    detail: { formId?: number | null; recordId?: number | null } = {},
  ): void {
    const win = windows.value.find((item) => item.menuId === menuId);
    if (!win) return;
    const tab = win.tabs.find((item) => item.id === tabId);
    if (!tab) return;
    const kind = tab.kind;
    if (kind !== 'root') closeTab(menuId, tabId);
    const payload: TabSavedDetail = {
      tabId,
      kind,
      formId: detail.formId ?? null,
      recordId: detail.recordId ?? null,
    };
    const listeners = tabSavedListeners.get(menuId);
    if (listeners) {
      for (const handler of [...listeners]) handler(payload);
    }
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

  /** 修改桌面图标排序方式：经设置服务保存到当前用户服务端偏好（乐观更新立即生效） */
  function setSortMode(mode: SortMode): void {
    void settings.updateDesktopPrefs({ sortBy: mode }).catch(() => undefined);
  }

  /** 修改桌面图标显示方式：经设置服务保存到当前用户服务端偏好（乐观更新立即生效） */
  function setViewMode(mode: ViewMode): void {
    void settings.updateDesktopPrefs({ viewMode: mode }).catch(() => undefined);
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
    openFormTab,
    openDesignerTab,
    activateTab,
    closeTab,
    completeTab,
    onTabSaved,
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
