<script setup lang="ts">
import { computed } from 'vue';
import { menuKey, useDesktopStore, type WindowState } from '@/stores/desktop';
import type { MenuItem } from '@/types/api';

const store = useDesktopStore();

interface DockEntry {
  win: WindowState;
  menu: MenuItem;
}

/** Dock 显示全部已打开窗口：最小化的窗口点击恢复，其余窗口点击聚焦 */
const entries = computed<DockEntry[]>(() =>
  store.windows
    .map((win) => ({ win, menu: store.menuById(win.menuId) }))
    .filter((entry): entry is DockEntry => Boolean(entry.menu)),
);
</script>

<template>
  <footer class="desktop-dock" data-testid="dock" aria-label="Dock">
    <span v-if="!entries.length" class="dock-empty">Dock</span>
    <button
      v-for="entry in entries"
      :key="entry.win.menuId"
      type="button"
      class="dock-item"
      :class="{
        'is-active': store.activeMenuId === entry.win.menuId,
        'is-minimized': entry.win.minimized,
      }"
      data-testid="dock-item"
      :data-menu-code="menuKey(entry.menu)"
      :data-minimized="entry.win.minimized ? 'true' : 'false'"
      :title="entry.menu.name"
      @click="store.clickDockItem(entry.win.menuId)"
    >
      <span class="dock-item-icon" aria-hidden="true">{{ entry.menu.icon }}</span>
      <span class="dock-item-label">{{ entry.menu.name }}</span>
    </button>
  </footer>
</template>
