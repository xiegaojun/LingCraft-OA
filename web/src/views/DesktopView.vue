<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { useAuthStore } from '@/stores/auth';
import { menuKey, useDesktopStore } from '@/stores/desktop';
import AppWindow from '@/components/desktop/AppWindow.vue';
import DesktopTaskbar from '@/components/desktop/DesktopTaskbar.vue';
import DesktopContextMenu from '@/components/desktop/DesktopContextMenu.vue';

const router = useRouter();
const auth = useAuthStore();
const desktop = useDesktopStore();

const loading = ref(true);
const loadError = ref('');
const contextMenu = ref<{ x: number; y: number } | null>(null);

const openMenuIds = computed(() => new Set(desktop.windows.map((win) => win.menuId)));

async function initDesktop(): Promise<void> {
  if (!auth.user) return;
  loading.value = true;
  loadError.value = '';
  try {
    await desktop.initialize(auth.user.id);
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : '桌面加载失败，请稍后重试';
  } finally {
    loading.value = false;
  }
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
  // 仅桌面空白处（图标、窗口、任务栏、搜索面板、右键菜单以外）弹出桌面右键菜单
  if (target?.closest('.app-window, .desktop-context-menu, .desktop-taskbar, .desktop-search-panel')) return;
  event.preventDefault();
  contextMenu.value = { x: event.clientX, y: event.clientY };
}

function onIconOpen(menuId: number): void {
  desktop.openMenu(menuId);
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
        <g fill="none" stroke="#2a3342" stroke-width="1.2">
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

    <main class="desktop-surface">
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
        <button
          v-for="(menu, index) in desktop.sortedMenus"
          :key="menu.id"
          type="button"
          class="desktop-icon"
          :class="{ 'has-window': openMenuIds.has(menu.id) }"
          :style="{ '--i': index }"
          :data-testid="`desktop-icon-${menuKey(menu)}`"
          :data-menu-code="menuKey(menu)"
          :data-menu-id="menu.id"
          :title="menu.name"
          @dblclick="onIconOpen(menu.id)"
          @keydown.enter.prevent="onIconOpen(menu.id)"
        >
          <span
            class="desktop-icon-glyph"
            :class="`tile-${index % 6}`"
            aria-hidden="true"
          >{{ menu.icon }}</span>
          <span class="desktop-icon-label" data-testid="desktop-icon-label">{{ menu.name }}</span>
          <span class="desktop-icon-dot" aria-hidden="true" />
        </button>
        <span v-if="!loading && !desktop.sortedMenus.length" class="desktop-empty">暂无可见菜单</span>
      </div>
      <div v-if="loading" class="desktop-loading">正在加载桌面…</div>
    </main>

    <div class="desktop-windows">
      <AppWindow v-for="entry in desktop.openWindows" :key="entry.win.menuId" :win="entry.win" :menu="entry.menu" />
    </div>

    <DesktopTaskbar @logout="handleLogout" />

    <DesktopContextMenu
      v-if="contextMenu"
      :x="contextMenu.x"
      :y="contextMenu.y"
      @close="closeContextMenu"
    />
  </div>
</template>