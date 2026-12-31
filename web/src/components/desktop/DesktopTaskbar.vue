<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { menuKey, useDesktopStore } from '@/stores/desktop';
import { useMenuSearch } from '@/composables/useMenuSearch';
import { menuContentTypeLabel } from '@/utils/menu';
import { useAuthStore } from '@/stores/auth';
import MenuIcon from '@/components/MenuIcon.vue';

const emit = defineEmits<{ (e: 'logout'): void }>();

const store = useDesktopStore();
const auth = useAuthStore();
const { query, panelOpen, activeIndex, results, openPanel, closePanel, onInput, setActive, openMenu, onKeydown } =
  useMenuSearch();

const searchInput = ref<HTMLInputElement | null>(null);
const resultList = ref<HTMLElement | null>(null);

const activeOptionId = computed(() => {
  const menu = results.value[activeIndex.value];
  return panelOpen.value && menu ? `menu-search-option-${menu.id}` : undefined;
});

// 键盘移动活动项时，把该项滚入结果列表视口
watch(activeIndex, async () => {
  await nextTick();
  resultList.value?.querySelector('.search-row.is-active')?.scrollIntoView({ block: 'nearest' });
});

function onGlobalKeydown(event: KeyboardEvent): void {
  if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
  const target = event.target as HTMLElement | null;
  if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
  event.preventDefault();
  searchInput.value?.focus();
}

const now = ref(new Date());
let timer: number | undefined;
onMounted(() => {
  document.addEventListener('keydown', onGlobalKeydown);
  timer = window.setInterval(() => {
    now.value = new Date();
  }, 1000);
});
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onGlobalKeydown);
  window.clearInterval(timer);
});

const clock = computed(() => now.value.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }));
const dateLabel = computed(() =>
  now.value.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' }),
);
const avatarText = computed(() => (auth.user?.name ?? '?').slice(0, 1));
</script>

<template>
  <footer class="desktop-taskbar" data-testid="taskbar" aria-label="任务栏">
    <span class="taskbar-brand" aria-hidden="true">LC</span>

    <div v-if="panelOpen" class="desktop-search-panel">
      <div class="search-head">
        <span>{{ query ? `匹配 “${query}”` : '全部菜单' }}</span>
        <span class="search-count">{{ results.length }}</span>
      </div>
      <div id="menu-search-list" ref="resultList" class="search-list" role="listbox" aria-label="菜单搜索结果">
        <div v-if="!results.length" class="search-none">未找到匹配菜单</div>
        <button
          v-for="(menu, index) in results"
          :id="`menu-search-option-${menu.id}`"
          :key="menu.id"
          type="button"
          class="search-row"
          :class="{ 'is-active': index === activeIndex }"
          role="option"
          :aria-selected="index === activeIndex"
          @mousedown.prevent
          @click="openMenu(menu)"
          @mouseenter="setActive(index)"
        >
          <span class="search-ico" aria-hidden="true"><MenuIcon :icon="menu.icon" :icon-type="menu.iconType" /></span>
          <span class="search-name">{{ menu.name }}</span>
          <span class="search-type">{{ menuContentTypeLabel(menu.contentType) }}</span>
        </button>
      </div>
      <div class="search-foot">↑↓ 选择 · Enter 打开 · Esc 关闭</div>
    </div>

    <div class="taskbar-search">
      <span class="taskbar-search-icon" aria-hidden="true">⌕</span>
      <input
        ref="searchInput"
        v-model="query"
        type="text"
        class="taskbar-search-input"
        placeholder="搜索菜单…"
        autocomplete="off"
        role="combobox"
        aria-label="搜索菜单"
        aria-autocomplete="list"
        aria-controls="menu-search-list"
        :aria-expanded="panelOpen"
        :aria-activedescendant="activeOptionId"
        data-testid="menu-search"
        @focus="openPanel"
        @blur="closePanel"
        @input="onInput"
        @keydown="onKeydown"
      />
      <kbd v-if="!query" class="taskbar-search-kbd">/</kbd>
    </div>

    <div class="taskbar-tasks">
      <div v-for="entry in store.openWindows" :key="entry.win.menuId" class="task-item-wrap">
        <button
          type="button"
          class="task-item"
          :class="{ 'is-active': store.activeMenuId === entry.win.menuId, 'is-minimized': entry.win.minimized }"
          data-testid="taskbar-item"
          :data-menu-code="menuKey(entry.menu)"
          :data-minimized="entry.win.minimized ? 'true' : 'false'"
          :title="entry.menu.name"
          @click="store.clickTaskbarItem(entry.win.menuId)"
        >
          <span class="task-item-icon" aria-hidden="true">
            <MenuIcon :icon="entry.menu.icon" :icon-type="entry.menu.iconType" />
          </span>
          <span class="task-item-label">{{ entry.menu.name }}</span>
        </button>
        <button
          type="button"
          class="task-item-close"
          data-testid="taskbar-item-close"
          :data-menu-code="menuKey(entry.menu)"
          :title="`关闭 ${entry.menu.name}`"
          :aria-label="`关闭 ${entry.menu.name}`"
          @click.stop="store.closeWindow(entry.win.menuId)"
        >
          <svg viewBox="0 0 10 10" aria-hidden="true" focusable="false">
            <path
              d="M1.5 1.5l7 7M8.5 1.5l-7 7"
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
            />
          </svg>
        </button>
      </div>
    </div>

    <div class="taskbar-user">
      <div class="taskbar-clock">
        <strong>{{ clock }}</strong>
        <span>{{ dateLabel }}</span>
      </div>
      <span class="taskbar-divider" aria-hidden="true" />
      <img
        v-if="auth.user?.avatarUrl"
        class="taskbar-avatar taskbar-avatar-image"
        :src="auth.user.avatarUrl"
        alt="当前用户头像"
        data-testid="taskbar-avatar-image"
      />
      <span v-else class="taskbar-avatar" aria-hidden="true" data-testid="taskbar-avatar">{{ avatarText }}</span>
      <span class="taskbar-username" data-testid="current-user"
        >{{ auth.user?.name }}（{{ auth.user?.username }}）</span
      >
      <button type="button" class="taskbar-logout" data-testid="logout" title="退出登录" @click="emit('logout')">
        <!-- 内联 SVG 电源图标：避免依赖字体中可能缺失的 ⏻ 字符 -->
        <svg class="taskbar-logout-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
          <path d="M8 1.75v6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" />
          <path
            d="M4.4 4.05a5.25 5.25 0 1 0 7.2 0"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            stroke-linecap="round"
          />
        </svg>
        <span>退出</span>
      </button>
    </div>
  </footer>
</template>
