<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { useAuthStore } from '@/stores/auth';
import { menuKey, useDesktopStore } from '@/stores/desktop';
import AppWindow from '@/components/desktop/AppWindow.vue';
import DesktopDock from '@/components/desktop/DesktopDock.vue';
import DesktopContextMenu from '@/components/desktop/DesktopContextMenu.vue';
import type { MenuItem } from '@/types/api';

const router = useRouter();
const auth = useAuthStore();
const desktop = useDesktopStore();

const loading = ref(true);
const loadError = ref('');
const contextMenu = ref<{ x: number; y: number } | null>(null);

/** 已打开窗口（过滤掉菜单已不存在的窗口） */
const openWindows = computed(() =>
  desktop.windows
    .map((win) => ({ win, menu: desktop.menuById(win.menuId) }))
    .filter((entry): entry is { win: (typeof desktop.windows)[number]; menu: MenuItem } => Boolean(entry.menu)),
);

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
  if (event.key === 'Escape') {
    contextMenu.value = null;
  }
}

function closeContextMenu(): void {
  contextMenu.value = null;
}

function onDesktopContextMenu(event: MouseEvent): void {
  const target = event.target as HTMLElement | null;
  // 仅桌面空白处（图标、窗口、Dock、右键菜单以外）弹出桌面右键菜单
  if (target?.closest('.app-window, .desktop-context-menu, .desktop-dock')) return;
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
    <div class="desktop-wallpaper" aria-hidden="true" />

    <header class="desktop-topbar">
      <span class="desktop-brand">LingCraft-OA</span>
      <div class="desktop-user">
        <span class="desktop-user-name" data-testid="current-user">
          {{ auth.user?.name }}（{{ auth.user?.username }}）
        </span>
        <el-button class="desktop-logout" size="small" data-testid="logout" @click="handleLogout">退出登录</el-button>
      </div>
    </header>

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
          v-for="menu in desktop.sortedMenus"
          :key="menu.id"
          type="button"
          class="desktop-icon"
          :data-testid="`desktop-icon-${menuKey(menu)}`"
          :data-menu-code="menuKey(menu)"
          :data-menu-id="menu.id"
          :title="menu.name"
          @dblclick="onIconOpen(menu.id)"
          @keydown.enter.prevent="onIconOpen(menu.id)"
        >
          <span class="desktop-icon-glyph" aria-hidden="true">{{ menu.icon }}</span>
          <span class="desktop-icon-label" data-testid="desktop-icon-label">{{ menu.name }}</span>
        </button>
        <span v-if="!loading && !desktop.sortedMenus.length" class="desktop-empty">暂无可见菜单</span>
      </div>
    </main>

    <div class="desktop-windows">
      <AppWindow v-for="entry in openWindows" :key="entry.win.menuId" :win="entry.win" :menu="entry.menu" />
    </div>

    <DesktopDock />

    <DesktopContextMenu
      v-if="contextMenu"
      :x="contextMenu.x"
      :y="contextMenu.y"
      @close="closeContextMenu"
    />
  </div>
</template>
