<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { ApiError } from '@/api/http';
import { useAuthStore } from '@/stores/auth';
import { menuKey, useDesktopStore, type DesktopItem } from '@/stores/desktop';
import { useSettingsStore } from '@/stores/settings';
import AppWindow from '@/components/desktop/AppWindow.vue';
import DesktopTaskbar from '@/components/desktop/DesktopTaskbar.vue';
import DesktopContextMenu from '@/components/desktop/DesktopContextMenu.vue';
import DesktopGroupContextMenu from '@/components/desktop/DesktopGroupContextMenu.vue';
import DesktopGroupDialog from '@/components/desktop/DesktopGroupDialog.vue';
import DesktopGroupPanel from '@/components/desktop/DesktopGroupPanel.vue';
import TodoWidget from '@/components/desktop/TodoWidget.vue';
import VersionUpdateBar from '@/components/desktop/VersionUpdateBar.vue';
import MenuIcon from '@/components/MenuIcon.vue';
import {
  DESKTOP_GROUP_DRAG_MIME,
  clearActiveDesktopDrag,
  getActiveDesktopDrag,
  hasDesktopItemDrag,
  hasMenuDrag,
  readDraggedMenuId,
  setActiveDesktopDrag,
  writeDraggedGroupId,
  writeDraggedMenuId,
} from '@/utils/desktop-dnd';
import { normalizeMenuIconType } from '@/utils/menu-icons';
import type { DesktopGroup, MenuIconType, MenuItem } from '@/types/api';

const router = useRouter();
const auth = useAuthStore();
const desktop = useDesktopStore();
const settings = useSettingsStore();

const loading = ref(true);
const loadError = ref('');
const contextMenu = ref<{ x: number; y: number } | null>(null);
/** 分组图标右键菜单（位置与目标分组） */
const groupContextMenu = ref<{ x: number; y: number; group: DesktopGroup } | null>(null);
const groupDialogVisible = ref(false);
const editingGroup = ref<DesktopGroup | null>(null);
/** 当前打开的分组面板分组 id（null 表示未打开） */
const panelGroupId = ref<string | null>(null);
/** 拖拽应用悬停中的分组图标 id（拖放高亮） */
const dropTargetGroupId = ref<string | null>(null);
/** 顶层手动排序插入指示线目标：目标项 key 与插入侧（before=左缘 / after=右缘） */
const dropIndicator = ref<{ key: string; side: 'before' | 'after' } | null>(null);

const openMenuIds = computed(() => new Set(desktop.windows.map((win) => win.menuId)));
/** 待办浮窗：仅当用户拥有工作台（flow-center）菜单权限且设置中开启待办浮窗时显示 */
const showTodoWidget = computed(() => auth.hasMenuCode('flow-center') && settings.todoWidgetEnabled);
/** 当前打开的分组面板对应的分组（分组被删除时自动关闭面板） */
const panelGroup = computed<DesktopGroup | null>(
  () => desktop.groups.find((group) => group.id === panelGroupId.value) ?? null,
);
/** 分组面板内可见应用（按当前用户菜单权限过滤） */
const panelMenus = computed<MenuItem[]>(() => (panelGroup.value ? desktop.groupMenus(panelGroup.value) : []));

async function loadDesktop(task: () => Promise<void>, fallbackMessage: string): Promise<void> {
  loading.value = true;
  loadError.value = '';
  try {
    await task();
  } catch (error) {
    loadError.value = error instanceof Error && error.message ? error.message : fallbackMessage;
  } finally {
    loading.value = false;
  }
}

/** 进入桌面：显示加载动效并加载菜单/窗口状态；失败显示错误重试态 */
async function initDesktop(): Promise<void> {
  if (!auth.user) return;
  const userId = auth.user.id;
  await loadDesktop(() => desktop.initialize(userId), '桌面加载失败，请稍后重试');
}

/** 右键「刷新」：与进入桌面共用同一加载动效重新拉取菜单；失败保留错误重试态 */
async function refreshDesktop(): Promise<void> {
  await loadDesktop(() => desktop.refreshDesktop(), '桌面刷新失败，请稍后重试');
}

onMounted(() => {
  document.addEventListener('keydown', onKeydown);
  void initDesktop();
});

onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown);
});

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    contextMenu.value = null;
    groupContextMenu.value = null;
    clearDragFeedback();
  }
}

function closeContextMenu(): void {
  contextMenu.value = null;
}

function onDesktopPointerDown(event: PointerEvent): void {
  closeContextMenu();
  const target = event.target as HTMLElement | null;
  if (!target?.closest('.desktop-group-context-menu')) {
    groupContextMenu.value = null;
  }
  // 点击分组面板或分组图标以外区域时关闭分组面板（分组图标的双击用于打开面板）
  if (target?.closest('.desktop-group-panel, .desktop-group-icon')) return;
  panelGroupId.value = null;
}

function onDesktopContextMenu(event: MouseEvent): void {
  const target = event.target as HTMLElement | null;
  // 仅桌面空白处（图标、窗口、任务栏、搜索面板、待办浮窗、分组面板、右键菜单以外）弹出桌面右键菜单
  if (
    target?.closest(
      '.app-window, .desktop-context-menu, .desktop-taskbar, .desktop-search-panel, .todo-widget, .desktop-group-panel, .desktop-group-context-menu',
    )
  ) {
    return;
  }
  event.preventDefault();
  contextMenu.value = { x: event.clientX, y: event.clientY };
}

function onIconOpen(menuId: number): void {
  desktop.openMenu(menuId);
}

/** 打开新增分组弹窗 */
function openAddGroup(): void {
  editingGroup.value = null;
  groupDialogVisible.value = true;
}

/** 打开编辑分组弹窗 */
function openEditGroup(group: DesktopGroup): void {
  editingGroup.value = group;
  groupDialogVisible.value = true;
}

/** 右键分组图标：打开分组右键菜单（打开 / 编辑 / 删除） */
function openGroupContextMenu(event: MouseEvent, group: DesktopGroup): void {
  contextMenu.value = null;
  groupContextMenu.value = { x: event.clientX, y: event.clientY, group };
}

/** 分组右键「打开」：显示分组面板 */
function onGroupMenuOpen(): void {
  const group = groupContextMenu.value?.group;
  groupContextMenu.value = null;
  if (group) openGroupPanel(group);
}

/** 分组右键「编辑」：打开编辑弹窗 */
function onGroupMenuEdit(): void {
  const group = groupContextMenu.value?.group;
  groupContextMenu.value = null;
  if (group) openEditGroup(group);
}

/** 分组右键「删除」：确认后只删分组，应用自动回到桌面（不删菜单、不改权限） */
async function onGroupMenuDelete(): Promise<void> {
  const group = groupContextMenu.value?.group;
  groupContextMenu.value = null;
  if (!group) return;
  try {
    await ElMessageBox.confirm(`确定删除分组「${group.name}」吗？应用将回到桌面，菜单与权限不变。`, '删除分组', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    });
  } catch {
    return;
  }
  try {
    await desktop.removeGroup(group.id);
    ElMessage.success('分组已删除');
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '删除分组失败，请稍后重试');
  }
}

/** 打开分组面板（双击分组图标或右键「打开」） */
function openGroupPanel(group: DesktopGroup): void {
  contextMenu.value = null;
  panelGroupId.value = group.id;
}

function closeGroupPanel(): void {
  panelGroupId.value = null;
}

/** 分组面板内双击应用：打开应用窗口并收起面板 */
function onPanelOpen(menuId: number): void {
  panelGroupId.value = null;
  desktop.openMenu(menuId);
}

/** 分组操作（移入/移出/移动分组）失败提示；乐观更新由 settings store 负责回滚 */
async function runGroupAction(action: Promise<void>, fallbackMessage: string): Promise<void> {
  try {
    await action;
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : fallbackMessage);
  }
}

/** 分组面板内右键「移出分组」：应用回到桌面顶层 */
function onPanelRemove(menuId: number): void {
  const groupId = panelGroupId.value ?? undefined;
  void runGroupAction(desktop.removeMenuFromGroup(menuId, groupId), '移出分组失败，请稍后重试');
}

function clearDragFeedback(): void {
  dropTargetGroupId.value = null;
  dropIndicator.value = null;
}

function clearAllDragState(): void {
  clearDragFeedback();
  clearActiveDesktopDrag();
}

/** 桌面顶层菜单或分组图标开始拖拽：写入各自 MIME 与共享拖拽源信息（分组不可嵌套，但可参与顶层排序） */
function onTopLevelDragStart(event: DragEvent, item: DesktopItem): void {
  clearDragFeedback();
  contextMenu.value = null;
  if (item.kind === 'menu') {
    writeDraggedMenuId(event, item.menu.id);
    setActiveDesktopDrag({ kind: 'menu', key: item.key, menuId: item.menu.id, fromGroupId: null });
  } else {
    writeDraggedGroupId(event, item.group.id);
    setActiveDesktopDrag({ kind: 'group', key: item.key, groupId: item.group.id, fromGroupId: null });
  }
}

type ItemDropZone = 'group' | 'before' | 'after';

/**
 * 顶层落点区分：
 * - 拖拽源为菜单且目标为分组图标、鼠标落在图标中间区域（横向 25%–75%、纵向 20%–80%）→ 加入分组；
 * - 其余情况（普通菜单图标任意位置、分组图标左/右边缘区域、分组图标互拖）→ 按水平中心决定插前或插后重排。
 */
function computeItemDropZone(event: DragEvent, item: DesktopItem): ItemDropZone {
  const current = event.currentTarget as HTMLElement | null;
  const rect = current?.getBoundingClientRect();
  const relX = rect && rect.width > 0 ? (event.clientX - rect.left) / rect.width : 0.5;
  const relY = rect && rect.height > 0 ? (event.clientY - rect.top) / rect.height : 0.5;
  const active = getActiveDesktopDrag();
  const isMenuSource = active ? active.kind === 'menu' : hasMenuDrag(event);
  if (item.kind === 'group' && isMenuSource && relX >= 0.25 && relX <= 0.75 && relY >= 0.2 && relY <= 0.8) {
    return 'group';
  }
  return relX < 0.5 ? 'before' : 'after';
}

function onTopLevelDragOver(event: DragEvent, item: DesktopItem): void {
  if (!hasDesktopItemDrag(event)) return;
  event.preventDefault();
  event.stopPropagation();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  const zone = computeItemDropZone(event, item);
  if (zone === 'group' && item.kind === 'group') {
    dropTargetGroupId.value = item.group.id;
    dropIndicator.value = null;
  } else {
    dropTargetGroupId.value = null;
    dropIndicator.value = { key: item.key, side: zone === 'after' ? 'after' : 'before' };
  }
}

function onTopLevelDragLeave(event: DragEvent, item: DesktopItem): void {
  const current = event.currentTarget as HTMLElement | null;
  const related = event.relatedTarget as Node | null;
  if (current && related && current.contains(related)) return;
  if (item.kind === 'group' && dropTargetGroupId.value === item.group.id) dropTargetGroupId.value = null;
  if (dropIndicator.value?.key === item.key) dropIndicator.value = null;
}

/** 从拖拽事件解析源 key（menu:<id> 或 group:<id>） */
function resolveDraggedKey(event: DragEvent): string | null {
  const active = getActiveDesktopDrag();
  const menuId = readDraggedMenuId(event) ?? active?.menuId ?? null;
  const isMenu = active ? active.kind === 'menu' : hasMenuDrag(event);
  if (isMenu) return menuId !== null ? `menu:${menuId}` : null;
  const groupId = active?.groupId ?? event.dataTransfer?.getData(DESKTOP_GROUP_DRAG_MIME) ?? '';
  return groupId ? `group:${groupId}` : null;
}

/**
 * 顶层重排持久化：计算新顶层 key 顺序；若源项原在分组内（如从分组面板拖出），
 * 同步把其从分组 menuIds 移除，groups 与 customOrder/sortBy 合并为一次 PUT 提交。
 */
function commitTopLevelOrder(dragKey: string, targetKey: string | null, side: 'before' | 'after' | 'end'): void {
  const currentKeys = desktop.desktopItems.map((item) => item.key);
  const nextGroups = (() => {
    if (!dragKey.startsWith('menu:')) return undefined;
    const menuId = Number(dragKey.slice('menu:'.length));
    if (!desktop.groups.some((group) => group.menuIds.includes(menuId))) return undefined;
    return desktop.groups.map((group) => ({ ...group, menuIds: group.menuIds.filter((id) => id !== menuId) }));
  })();
  const baseKeys = currentKeys.filter((key) => key !== dragKey);
  if (targetKey !== null && side !== 'end' && targetKey !== dragKey) {
    const targetIndex = baseKeys.indexOf(targetKey);
    if (targetIndex >= 0) {
      const insertIndex = side === 'after' ? targetIndex + 1 : targetIndex;
      const nextKeys = [...baseKeys.slice(0, insertIndex), dragKey, ...baseKeys.slice(insertIndex)];
      void runGroupAction(desktop.reorderDesktopItems(nextKeys, nextGroups), '桌面排序保存失败，请稍后重试');
      return;
    }
  }
  void runGroupAction(desktop.reorderDesktopItems([...baseKeys, dragKey], nextGroups), '桌面排序保存失败，请稍后重试');
}

function onTopLevelDrop(event: DragEvent, item: DesktopItem): void {
  if (!hasDesktopItemDrag(event)) return;
  event.preventDefault();
  event.stopPropagation();
  const zone = computeItemDropZone(event, item);
  const dragKey = resolveDraggedKey(event);
  clearDragFeedback();
  if (!dragKey || dragKey === item.key) {
    clearActiveDesktopDrag();
    return;
  }
  if (zone === 'group' && item.kind === 'group' && dragKey.startsWith('menu:')) {
    const menuId = Number(dragKey.slice('menu:'.length));
    void runGroupAction(desktop.moveMenuToGroup(menuId, item.group.id), '移入分组失败，请稍后重试');
  } else {
    commitTopLevelOrder(dragKey, item.key, zone === 'after' ? 'after' : 'before');
  }
  clearActiveDesktopDrag();
}

function onDesktopDragOver(event: DragEvent): void {
  if (!hasDesktopItemDrag(event)) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  // 冒泡到桌面空白区域（图标 dragover 已阻止冒泡）时清除图标上的插入指示线
  clearDragFeedback();
}

/** 拖到桌面空白区域末尾：源项追加到顶层顺序末尾；若原在分组内同时移出分组 */
function onDesktopDrop(event: DragEvent): void {
  if (!hasDesktopItemDrag(event)) return;
  event.preventDefault();
  const dragKey = resolveDraggedKey(event);
  clearAllDragState();
  if (!dragKey) return;
  commitTopLevelOrder(dragKey, null, 'end');
}

function onDesktopDragEnd(): void {
  clearAllDragState();
}

/** 分组面板组内拖拽换位：持久化 menuIds，失败提示并由 settings store 回滚 */
function onPanelReorder(menuIds: number[]): void {
  const groupId = panelGroupId.value;
  if (!groupId) return;
  void runGroupAction(desktop.reorderGroupMenus(groupId, menuIds), '组内排序保存失败，请稍后重试');
}

/** 桌面图标磁贴：图片/扁平彩色 SVG 图标自带底板不叠加色块底色，文字与 Element 图标按序使用 tile-0..5 */
function glyphTileClass(item: { iconType: MenuIconType }, index: number): string {
  const iconType = normalizeMenuIconType(item.iconType);
  if (iconType === 'image') {
    return 'is-image';
  }
  if (iconType === 'svg') {
    return 'is-svg';
  }
  return `tile-${index % 6}`;
}

async function handleLogout(): Promise<void> {
  await auth.logout();
  await router.replace({ name: 'login' });
}
</script>

<template>
  <div
    class="desktop-shell"
    data-testid="desktop"
    :data-sort-mode="desktop.sortMode"
    :data-view-mode="desktop.viewMode"
    @pointerdown="onDesktopPointerDown"
    @contextmenu="onDesktopContextMenu"
    @dragover="onDesktopDragOver"
    @drop="onDesktopDrop"
    @dragend="onDesktopDragEnd"
  >
    <div class="desktop-wallpaper" aria-hidden="true">
      <svg class="wallpaper-contour" viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice">
        <g fill="none" stroke-width="1.2">
          <path d="M-40 620 C 240 540 420 700 720 600 S 1240 520 1500 640" />
          <path d="M-40 680 C 240 600 420 760 720 660 S 1240 580 1500 700" />
          <path d="M-40 740 C 240 660 420 820 720 720 S 1240 640 1500 760" />
          <path d="M-40 800 C 240 720 420 880 720 780 S 1240 700 1500 820" />
          <path d="M-40 200 C 300 140 520 260 820 180 S 1280 120 1500 220" opacity="0.5" />
          <path d="M-40 260 C 300 200 520 320 820 240 S 1280 180 1500 280" opacity="0.5" />
        </g>
      </svg>
      <div class="wallpaper-hatch" />
    </div>

    <main class="desktop-surface" :class="{ 'has-todo-widget': showTodoWidget }">
      <div v-if="loadError" class="desktop-error" data-testid="desktop-error">
        <p>{{ loadError }}</p>
        <el-button size="small" type="primary" data-testid="desktop-retry" @click="initDesktop">重新加载</el-button>
      </div>
      <div
        v-else
        class="desktop-icons"
        :class="`view-${desktop.viewMode}`"
        data-testid="desktop-icons"
        :data-view-mode="desktop.viewMode"
      >
        <template v-for="(item, index) in desktop.desktopItems" :key="item.key">
          <button
            v-if="item.kind === 'menu'"
            type="button"
            class="desktop-icon"
            :class="{
              'has-window': openMenuIds.has(item.menu.id),
              'is-drop-before': dropIndicator?.key === item.key && dropIndicator.side === 'before',
              'is-drop-after': dropIndicator?.key === item.key && dropIndicator.side === 'after',
            }"
            :style="{ '--i': index }"
            :data-testid="`desktop-icon-${menuKey(item.menu)}`"
            :data-menu-code="menuKey(item.menu)"
            :data-menu-id="item.menu.id"
            :data-drop-side="dropIndicator?.key === item.key ? dropIndicator.side : undefined"
            :title="item.menu.name"
            draggable="true"
            @dragstart="onTopLevelDragStart($event, item)"
            @dragover="onTopLevelDragOver($event, item)"
            @dragleave="onTopLevelDragLeave($event, item)"
            @drop="onTopLevelDrop($event, item)"
            @dblclick="onIconOpen(item.menu.id)"
            @keydown.enter.prevent="onIconOpen(item.menu.id)"
          >
            <span class="desktop-icon-glyph" :class="glyphTileClass(item.menu, index)" aria-hidden="true">
              <MenuIcon :icon="item.menu.icon" :icon-type="item.menu.iconType" />
            </span>
            <span class="desktop-icon-label" data-testid="desktop-icon-label">{{ item.menu.name }}</span>
            <span class="desktop-icon-dot" aria-hidden="true" />
          </button>
          <button
            v-else
            type="button"
            class="desktop-icon desktop-group-icon"
            :class="{
              'is-drop-target': dropTargetGroupId === item.group.id,
              'is-drop-before': dropIndicator?.key === item.key && dropIndicator.side === 'before',
              'is-drop-after': dropIndicator?.key === item.key && dropIndicator.side === 'after',
            }"
            :style="{ '--i': index }"
            :data-testid="`desktop-group-${item.group.id}`"
            :data-group-id="item.group.id"
            :data-drop-side="dropIndicator?.key === item.key ? dropIndicator.side : undefined"
            :title="item.group.name"
            draggable="true"
            @dragstart="onTopLevelDragStart($event, item)"
            @dragover="onTopLevelDragOver($event, item)"
            @dragleave="onTopLevelDragLeave($event, item)"
            @drop="onTopLevelDrop($event, item)"
            @dblclick="openGroupPanel(item.group)"
            @keydown.enter.prevent="openGroupPanel(item.group)"
            @contextmenu.prevent.stop="openGroupContextMenu($event, item.group)"
          >
            <span class="desktop-icon-glyph" :class="glyphTileClass(item.group, index)" aria-hidden="true">
              <MenuIcon :icon="item.group.icon" :icon-type="item.group.iconType" />
            </span>
            <span class="desktop-icon-label" data-testid="desktop-icon-label">{{ item.group.name }}</span>
            <span class="desktop-group-count" aria-hidden="true">{{ desktop.groupMenus(item.group).length }}</span>
          </button>
        </template>
        <span v-if="!loading && !desktop.desktopItems.length" class="desktop-empty">暂无可见菜单</span>
      </div>
      <div
        v-if="loading"
        class="desktop-loading-overlay"
        data-testid="desktop-loading"
        role="status"
        aria-live="polite"
      >
        <div class="desktop-loading-spinner" data-testid="desktop-loading-spinner" aria-hidden="true">
          <span class="desktop-loading-ring" />
          <span class="desktop-loading-dot" />
          <span class="desktop-loading-dot" />
          <span class="desktop-loading-dot" />
        </div>
        <span class="desktop-loading-text">正在加载桌面…</span>
      </div>
    </main>

    <div class="desktop-windows">
      <AppWindow v-for="entry in desktop.openWindows" :key="entry.win.menuId" :win="entry.win" :menu="entry.menu" />
    </div>

    <TodoWidget v-if="showTodoWidget" />

    <DesktopTaskbar @logout="handleLogout" />

    <VersionUpdateBar />

    <DesktopContextMenu
      v-if="contextMenu"
      :x="contextMenu.x"
      :y="contextMenu.y"
      @close="closeContextMenu"
      @refresh="refreshDesktop"
      @add-group="openAddGroup"
    />

    <DesktopGroupContextMenu
      v-if="groupContextMenu"
      :x="groupContextMenu.x"
      :y="groupContextMenu.y"
      @open="onGroupMenuOpen"
      @edit="onGroupMenuEdit"
      @remove="onGroupMenuDelete"
    />

    <DesktopGroupPanel
      v-if="panelGroup"
      :group="panelGroup"
      :menus="panelMenus"
      @close="closeGroupPanel"
      @open="onPanelOpen"
      @remove="onPanelRemove"
      @reorder="onPanelReorder"
    />

    <DesktopGroupDialog v-model="groupDialogVisible" :group="editingGroup" />
  </div>
</template>
