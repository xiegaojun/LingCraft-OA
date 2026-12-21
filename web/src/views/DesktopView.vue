<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { useAuthStore } from '@/stores/auth';
import { menuKey, useDesktopStore } from '@/stores/desktop';
import { useSettingsStore } from '@/stores/settings';
import AppWindow from '@/components/desktop/AppWindow.vue';
import DesktopTaskbar from '@/components/desktop/DesktopTaskbar.vue';
import DesktopContextMenu from '@/components/desktop/DesktopContextMenu.vue';
import DesktopGroupDialog from '@/components/desktop/DesktopGroupDialog.vue';
import TodoWidget from '@/components/desktop/TodoWidget.vue';
import MenuIcon from '@/components/MenuIcon.vue';
import { normalizeMenuIconType } from '@/utils/menu-icons';
import type { DesktopGroup, MenuIconType } from '@/types/api';

const router = useRouter();
const auth = useAuthStore();
const desktop = useDesktopStore();
const settings = useSettingsStore();

const loading = ref(true);
const loadError = ref('');
const contextMenu = ref<{ x: number; y: number } | null>(null);
const groupDialogVisible = ref(false);
const editingGroup = ref<DesktopGroup | null>(null);

const openMenuIds = computed(() => new Set(desktop.windows.map((win) => win.menuId)));
/** 待办浮窗：仅当用户拥有工作台（flow-center）菜单权限且设置中开启待办浮窗时显示 */
const showTodoWidget = computed(() => auth.hasMenuCode('flow-center') && settings.todoWidgetEnabled);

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
  if (event.key === 'Escape') contextMenu.value = null;
}

function closeContextMenu(): void {
  contextMenu.value = null;
}

function onDesktopContextMenu(event: MouseEvent): void {
  const target = event.target as HTMLElement | null;
  // 仅桌面空白处（图标、窗口、任务栏、搜索面板、待办浮窗、右键菜单以外）弹出桌面右键菜单
  if (target?.closest('.app-window, .desktop-context-menu, .desktop-taskbar, .desktop-search-panel, .todo-widget')) {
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

/** 桌面图标磁贴：图片图标不叠加色块底色（直接显示图片），文字与 Element 图标按序使用 tile-0..5 */
function glyphTileClass(item: { iconType: MenuIconType }, index: number): string {
  return normalizeMenuIconType(item.iconType) === 'image' ? 'is-image' : `tile-${index % 6}`;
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
    @pointerdown="closeContextMenu"
    @contextmenu="onDesktopContextMenu"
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
            :class="{ 'has-window': openMenuIds.has(item.menu.id) }"
            :style="{ '--i': index }"
            :data-testid="`desktop-icon-${menuKey(item.menu)}`"
            :data-menu-code="menuKey(item.menu)"
            :data-menu-id="item.menu.id"
            :title="item.menu.name"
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
            :style="{ '--i': index }"
            :data-testid="`desktop-group-${item.group.id}`"
            :data-group-id="item.group.id"
            :title="item.group.name"
          >
            <span class="desktop-icon-glyph" :class="glyphTileClass(item.group, index)" aria-hidden="true">
              <MenuIcon :icon="item.group.icon" :icon-type="item.group.iconType" />
            </span>
            <span class="desktop-icon-label" data-testid="desktop-icon-label">{{ item.group.name }}</span>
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

    <DesktopContextMenu
      v-if="contextMenu"
      :x="contextMenu.x"
      :y="contextMenu.y"
      @close="closeContextMenu"
      @refresh="refreshDesktop"
      @add-group="openAddGroup"
    />

    <DesktopGroupDialog v-model="groupDialogVisible" :group="editingGroup" />
  </div>
</template>
