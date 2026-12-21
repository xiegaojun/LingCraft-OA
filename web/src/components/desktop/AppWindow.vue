<script setup lang="ts">
import { computed, ref } from 'vue';
import type { MenuItem } from '@/types/api';
import { menuKey, useDesktopStore, WINDOW_MIN_HEIGHT, WINDOW_MIN_WIDTH, type WindowState } from '@/stores/desktop';
import MenuContent from './MenuContent.vue';
import WindowTabContent from './WindowTabContent.vue';
import MenuIcon from '@/components/MenuIcon.vue';

const props = defineProps<{
  win: WindowState;
  menu: MenuItem;
}>();

const store = useDesktopStore();
const rootRef = ref<HTMLElement | null>(null);

const RESIZE_DIRS = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'] as const;
type ResizeDir = (typeof RESIZE_DIRS)[number];

const key = computed(() => menuKey(props.menu));
/** 仅根标签时保持原标题栏样式；出现子标签（≥2 个标签）时标签栏并入标题栏同一行 */
const showTabs = computed(() => props.win.tabs.length > 1);

const windowStyle = computed(() => {
  if (props.win.maximized) {
    return { zIndex: props.win.zIndex };
  }
  return {
    left: `${props.win.x}px`,
    top: `${props.win.y}px`,
    width: `${props.win.width}px`,
    height: `${props.win.height}px`,
    zIndex: props.win.zIndex,
  };
});

function layerSize(): { width: number; height: number } {
  const parent = rootRef.value?.parentElement;
  if (parent) {
    const rect = parent.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      return { width: rect.width, height: rect.height };
    }
  }
  return { width: window.innerWidth, height: window.innerHeight };
}

function onWindowPointerDown(): void {
  store.focusWindow(props.win.menuId);
}

// ---------- 拖拽移动（Pointer Events） ----------

interface DragState {
  startX: number;
  startY: number;
  origX: number;
  origY: number;
  layerW: number;
  layerH: number;
}

let dragState: DragState | null = null;

function onDragStart(event: PointerEvent): void {
  if (event.button !== 0 || props.win.maximized) return;
  const target = event.target as HTMLElement | null;
  if (target?.closest('.app-window-actions, .app-window-tab')) return;
  const layer = layerSize();
  dragState = {
    startX: event.clientX,
    startY: event.clientY,
    origX: props.win.x,
    origY: props.win.y,
    layerW: layer.width,
    layerH: layer.height,
  };
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  window.addEventListener('pointermove', onDragMove);
  window.addEventListener('pointerup', onDragEnd);
  window.addEventListener('pointercancel', onDragEnd);
  event.preventDefault();
}

function onDragMove(event: PointerEvent): void {
  if (!dragState) return;
  const dx = event.clientX - dragState.startX;
  const dy = event.clientY - dragState.startY;
  // 保证标题栏始终有一部分留在桌面窗口层内，便于再次抓取
  const minX = -(props.win.width - 96);
  const maxX = Math.max(minX, dragState.layerW - 96);
  const x = Math.min(maxX, Math.max(minX, dragState.origX + dx));
  const maxY = Math.max(0, dragState.layerH - 40);
  const y = Math.min(maxY, Math.max(0, dragState.origY + dy));
  store.updateWindowRect(props.win.menuId, { x, y });
}

function onDragEnd(): void {
  if (!dragState) return;
  dragState = null;
  window.removeEventListener('pointermove', onDragMove);
  window.removeEventListener('pointerup', onDragEnd);
  window.removeEventListener('pointercancel', onDragEnd);
  store.persist();
}

// ---------- 8 向缩放（Pointer Events） ----------

interface ResizeState {
  dir: ResizeDir;
  startX: number;
  startY: number;
  origX: number;
  origY: number;
  origW: number;
  origH: number;
  layerW: number;
  layerH: number;
}

let resizeState: ResizeState | null = null;

function onResizeStart(event: PointerEvent, dir: ResizeDir): void {
  if (event.button !== 0 || props.win.maximized) return;
  const layer = layerSize();
  resizeState = {
    dir,
    startX: event.clientX,
    startY: event.clientY,
    origX: props.win.x,
    origY: props.win.y,
    origW: props.win.width,
    origH: props.win.height,
    layerW: layer.width,
    layerH: layer.height,
  };
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  window.addEventListener('pointermove', onResizeMove);
  window.addEventListener('pointerup', onResizeEnd);
  window.addEventListener('pointercancel', onResizeEnd);
  event.preventDefault();
  event.stopPropagation();
}

function onResizeMove(event: PointerEvent): void {
  if (!resizeState) return;
  const { dir, startX, startY, origX, origY, origW, origH, layerW, layerH } = resizeState;
  const dx = event.clientX - startX;
  const dy = event.clientY - startY;
  let left = origX;
  let top = origY;
  let right = origX + origW;
  let bottom = origY + origH;
  if (dir.includes('e')) {
    right = Math.min(layerW, Math.max(left + WINDOW_MIN_WIDTH, origX + origW + dx));
  }
  if (dir.includes('s')) {
    bottom = Math.min(layerH, Math.max(top + WINDOW_MIN_HEIGHT, origY + origH + dy));
  }
  if (dir.includes('w')) {
    left = Math.max(0, Math.min(right - WINDOW_MIN_WIDTH, origX + dx));
  }
  if (dir.includes('n')) {
    top = Math.max(0, Math.min(bottom - WINDOW_MIN_HEIGHT, origY + dy));
  }
  store.updateWindowRect(props.win.menuId, { x: left, y: top, width: right - left, height: bottom - top });
}

function onResizeEnd(): void {
  if (!resizeState) return;
  resizeState = null;
  window.removeEventListener('pointermove', onResizeMove);
  window.removeEventListener('pointerup', onResizeEnd);
  window.removeEventListener('pointercancel', onResizeEnd);
  store.persist();
}

function onTitleDoubleClick(): void {
  store.toggleMaximize(props.win.menuId);
}
</script>

<template>
  <section
    ref="rootRef"
    v-show="!win.minimized"
    class="app-window"
    :class="{ 'is-maximized': win.maximized }"
    :style="windowStyle"
    :data-testid="'window'"
    :data-menu-code="key"
    :data-menu-id="menu.id"
    :data-maximized="win.maximized ? 'true' : 'false'"
    :data-minimized="win.minimized ? 'true' : 'false'"
    role="dialog"
    :aria-label="menu.name"
    @pointerdown.capture="onWindowPointerDown"
  >
    <header
      class="app-window-titlebar"
      :class="{ 'has-tabs': showTabs }"
      data-testid="window-titlebar"
      @pointerdown="onDragStart"
      @dblclick="onTitleDoubleClick"
    >
      <template v-if="!showTabs">
        <span class="app-window-icon" aria-hidden="true">
          <MenuIcon :icon="menu.icon" :icon-type="menu.iconType" />
        </span>
        <span class="app-window-title">{{ menu.name }}</span>
      </template>
      <nav
        v-else
        class="app-window-tabs"
        data-testid="window-tabs"
        role="tablist"
        aria-label="窗口标签页"
        @dblclick.stop
      >
        <div
          v-for="tab in win.tabs"
          :key="tab.id"
          class="app-window-tab"
          :class="{ 'is-active': tab.id === win.activeTabId }"
          role="tab"
          :aria-selected="tab.id === win.activeTabId ? 'true' : 'false'"
          :data-testid="tab.kind === 'root' ? 'window-tab-root' : 'window-tab'"
          :data-tab-kind="tab.kind"
          :data-active="tab.id === win.activeTabId ? 'true' : 'false'"
          :title="tab.kind === 'root' ? menu.name : tab.title"
          @click="store.activateTab(menu.id, tab.id)"
        >
          <span class="app-window-tab-label">{{ tab.kind === 'root' ? menu.name : tab.title }}</span>
          <button
            v-if="tab.kind !== 'root'"
            type="button"
            class="app-window-tab-close"
            title="关闭标签页"
            aria-label="关闭标签页"
            data-testid="window-tab-close"
            @pointerdown.stop
            @click.stop="store.closeTab(menu.id, tab.id)"
          >
            ✕
          </button>
        </div>
      </nav>
      <div class="app-window-actions" @pointerdown.stop @dblclick.stop>
        <button
          type="button"
          class="app-window-action"
          title="刷新"
          aria-label="刷新"
          data-testid="window-refresh"
          @click="store.refreshWindow(menu.id)"
        >
          ⟳
        </button>
        <button
          type="button"
          class="app-window-action"
          title="最小化"
          aria-label="最小化"
          data-testid="window-minimize"
          @click="store.minimizeWindow(menu.id)"
        >
          ─
        </button>
        <button
          type="button"
          class="app-window-action"
          :title="win.maximized ? '还原' : '最大化'"
          :aria-label="win.maximized ? '还原' : '最大化'"
          data-testid="window-maximize"
          @click="store.toggleMaximize(menu.id)"
        >
          <!-- 内联 SVG 图标：尺寸统一且垂直居中（避免字体字形偏小/偏下） -->
          <svg
            v-if="win.maximized"
            class="app-window-action-icon"
            viewBox="0 0 14 14"
            aria-hidden="true"
            focusable="false"
          >
            <rect
              x="1.6"
              y="3.9"
              width="8.5"
              height="8.5"
              rx="1.4"
              fill="none"
              stroke="currentColor"
              stroke-width="1.4"
            />
            <path
              d="M4.4 3.9V3.1c0-.8.6-1.5 1.4-1.5h5.2c.8 0 1.5.7 1.5 1.5v5.2c0 .8-.7 1.4-1.5 1.4h-.8"
              fill="none"
              stroke="currentColor"
              stroke-width="1.4"
              stroke-linejoin="round"
            />
          </svg>
          <svg v-else class="app-window-action-icon" viewBox="0 0 14 14" aria-hidden="true" focusable="false">
            <rect
              x="1.75"
              y="1.75"
              width="10.5"
              height="10.5"
              rx="1.5"
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
            />
          </svg>
        </button>
        <button
          type="button"
          class="app-window-action is-close"
          title="关闭"
          aria-label="关闭"
          data-testid="window-close"
          @click="store.closeWindow(menu.id)"
        >
          ✕
        </button>
      </div>
    </header>

    <div class="app-window-body">
      <div
        v-for="tab in win.tabs"
        v-show="tab.id === win.activeTabId"
        :key="tab.id"
        class="app-window-tab-panel"
        :data-tab-id="tab.id"
        :data-tab-kind="tab.kind"
      >
        <MenuContent
          v-if="tab.kind === 'root'"
          :key="`root:${win.reloadSeq}`"
          :menu="menu"
          :params="win.params"
          :window-menu-id="menu.id"
          :tab-id="tab.id"
        />
        <WindowTabContent v-else :win-menu-id="menu.id" :tab="tab" />
      </div>
    </div>

    <template v-if="!win.maximized">
      <div
        v-for="dir in RESIZE_DIRS"
        :key="dir"
        class="resize-handle"
        :class="`resize-${dir}`"
        :data-resize="dir"
        @pointerdown.stop="onResizeStart($event, dir)"
      />
    </template>
  </section>
</template>
