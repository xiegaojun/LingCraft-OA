<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import MenuIcon from '@/components/MenuIcon.vue';
import { menuKey } from '@/stores/desktop';
import { clearActiveDesktopDrag, setActiveDesktopDrag, writeDraggedMenuId } from '@/utils/desktop-dnd';
import { normalizeMenuIconType } from '@/utils/menu-icons';
import type { DesktopGroup, MenuItem } from '@/types/api';

/**
 * 桌面分组面板：双击分组图标打开，显示组内可见应用（已按权限过滤）；
 * 双击应用打开窗口；组内图标可拖拽换位重排 menuIds；应用可拖出面板（回到桌面顶层）、
 * 拖到其他分组图标（移动）或右键「移出分组」。
 */
const props = defineProps<{
  group: DesktopGroup;
  menus: MenuItem[];
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'open', menuId: number): void;
  (e: 'remove', menuId: number): void;
  (e: 'reorder', menuIds: number[]): void;
}>();

const ctxMenu = ref<{ x: number; y: number; menu: MenuItem } | null>(null);
/** 面板内拖拽换位状态：记录源菜单 id 与悬停目标菜单 id / 插入侧（before / after） */
const internalDragMenuId = ref<number | null>(null);
const reorderTarget = ref<{ menuId: number; side: 'before' | 'after' } | null>(null);

const ctxStyle = computed(() => {
  if (!ctxMenu.value) return {};
  const width = 152;
  const height = 44;
  const left = Math.max(8, Math.min(ctxMenu.value.x, window.innerWidth - width - 8));
  const top = Math.max(8, Math.min(ctxMenu.value.y, window.innerHeight - height - 8));
  return { left: `${left}px`, top: `${top}px` };
});

/** 图标磁贴：图片/扁平彩色 SVG 图标自带底板无底色，文字/Element 图标按序使用 tile-0..5（与桌面图标一致） */
function glyphClass(iconType: unknown, index: number): string {
  const type = normalizeMenuIconType(iconType);
  if (type === 'image') {
    return 'is-image';
  }
  if (type === 'svg') {
    return 'is-svg';
  }
  return `tile-${index % 6}`;
}

function onAppDragStart(event: DragEvent, menu: MenuItem): void {
  ctxMenu.value = null;
  internalDragMenuId.value = menu.id;
  reorderTarget.value = null;
  writeDraggedMenuId(event, menu.id);
  setActiveDesktopDrag({ kind: 'menu', key: `menu:${menu.id}`, menuId: menu.id, fromGroupId: props.group.id });
}

function relativeX(event: DragEvent): number {
  const current = event.currentTarget as HTMLElement | null;
  const rect = current?.getBoundingClientRect();
  if (!rect || rect.width <= 0) return 0.5;
  return (event.clientX - rect.left) / rect.width;
}

function onAppDragOver(event: DragEvent, targetMenu: MenuItem): void {
  if (internalDragMenuId.value === null) return;
  event.preventDefault();
  event.stopPropagation();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  reorderTarget.value = {
    menuId: targetMenu.id,
    side: relativeX(event) < 0.5 ? 'before' : 'after',
  };
}

function onAppDragLeave(targetMenu: MenuItem): void {
  if (reorderTarget.value?.menuId === targetMenu.id) reorderTarget.value = null;
}

/** 组内落点换位：插到目标图标前/后，同时把无权可见隐藏的菜单 id 保留在原槽位 */
function onAppDrop(event: DragEvent, targetMenu: MenuItem): void {
  if (internalDragMenuId.value === null) return;
  event.preventDefault();
  event.stopPropagation();
  const sourceId = internalDragMenuId.value;
  const side = relativeX(event) < 0.5 ? 'before' : 'after';
  clearInternalDrag();
  if (sourceId === targetMenu.id) return;

  const visibleIds = props.menus.map((menu) => menu.id);
  const visibleSet = new Set(visibleIds);
  if (!visibleSet.has(sourceId) || !visibleSet.has(targetMenu.id)) return;
  const without = visibleIds.filter((id) => id !== sourceId);
  const targetIndex = without.indexOf(targetMenu.id);
  const insertIndex = targetIndex + (side === 'after' ? 1 : 0);
  const nextVisible = [...without.slice(0, insertIndex), sourceId, ...without.slice(insertIndex)];
  let cursor = 0;
  const nextFull = props.group.menuIds.map((id) => (visibleSet.has(id) ? nextVisible[cursor++] : id));
  emit('reorder', nextFull);
}

function clearInternalDrag(): void {
  internalDragMenuId.value = null;
  reorderTarget.value = null;
}

function onAppDragEnd(): void {
  clearInternalDrag();
  clearActiveDesktopDrag();
}

function openContextMenu(event: MouseEvent, menu: MenuItem): void {
  ctxMenu.value = { x: event.clientX, y: event.clientY, menu };
}

function onPanelPointerDown(): void {
  ctxMenu.value = null;
}

function removeFromGroup(): void {
  const menu = ctxMenu.value?.menu;
  ctxMenu.value = null;
  if (menu) emit('remove', menu.id);
}

function onDocumentKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return;
  if (ctxMenu.value) {
    ctxMenu.value = null;
    return;
  }
  emit('close');
}

onMounted(() => document.addEventListener('keydown', onDocumentKeydown));
onBeforeUnmount(() => document.removeEventListener('keydown', onDocumentKeydown));
</script>

<template>
  <section
    class="desktop-group-panel"
    data-testid="desktop-group-panel"
    :data-group-id="props.group.id"
    role="dialog"
    :aria-label="`分组：${props.group.name}`"
    @pointerdown.stop="onPanelPointerDown"
    @contextmenu.prevent
    @dragover.prevent.stop
    @drop.stop.prevent
  >
    <header class="desktop-group-panel-header">
      <span
        class="desktop-icon-glyph desktop-group-panel-glyph"
        :class="glyphClass(props.group.iconType, 0)"
        aria-hidden="true"
      >
        <MenuIcon :icon="props.group.icon" :icon-type="props.group.iconType" />
      </span>
      <div class="desktop-group-panel-heading">
        <h2 class="desktop-group-panel-title" data-testid="desktop-group-panel-title">{{ props.group.name }}</h2>
        <span class="desktop-group-panel-count">{{ props.menus.length }} 个应用</span>
      </div>
      <button
        type="button"
        class="desktop-group-panel-close"
        data-testid="desktop-group-panel-close"
        aria-label="关闭分组面板"
        @click="emit('close')"
      >
        ×
      </button>
    </header>

    <div v-if="props.menus.length" class="desktop-group-panel-grid" data-testid="desktop-group-panel-grid">
      <button
        v-for="(menu, index) in props.menus"
        :key="menu.id"
        type="button"
        class="desktop-group-app"
        :class="{
          'is-dragging': internalDragMenuId === menu.id,
          'is-drop-before': reorderTarget?.menuId === menu.id && reorderTarget.side === 'before',
          'is-drop-after': reorderTarget?.menuId === menu.id && reorderTarget.side === 'after',
        }"
        :data-testid="`group-panel-icon-${menuKey(menu)}`"
        :data-menu-id="menu.id"
        :data-reorder-side="reorderTarget?.menuId === menu.id ? reorderTarget.side : undefined"
        :title="menu.name"
        draggable="true"
        @dragstart="onAppDragStart($event, menu)"
        @dragover="onAppDragOver($event, menu)"
        @dragleave="onAppDragLeave(menu)"
        @drop="onAppDrop($event, menu)"
        @dragend="onAppDragEnd"
        @dblclick="emit('open', menu.id)"
        @keydown.enter.prevent="emit('open', menu.id)"
        @contextmenu.prevent.stop="openContextMenu($event, menu)"
      >
        <span
          class="desktop-icon-glyph desktop-group-app-glyph"
          :class="glyphClass(menu.iconType, index)"
          aria-hidden="true"
        >
          <MenuIcon :icon="menu.icon" :icon-type="menu.iconType" />
        </span>
        <span class="desktop-group-app-label" data-testid="group-panel-icon-label">{{ menu.name }}</span>
      </button>
    </div>
    <div v-else class="desktop-group-panel-empty" data-testid="desktop-group-panel-empty">
      分组暂无应用，把桌面应用拖到分组图标上即可移入
    </div>

    <footer class="desktop-group-panel-hint">拖到其他分组图标可移动应用；拖出面板或右键可移出分组回到桌面</footer>

    <div
      v-if="ctxMenu"
      class="desktop-context-menu desktop-group-panel-menu"
      data-testid="group-panel-context-menu"
      role="menu"
      :style="ctxStyle"
      @pointerdown.stop
      @contextmenu.prevent
    >
      <div class="ctx-item" role="menuitem" data-testid="group-panel-remove" @click="removeFromGroup">
        <span>移出分组</span>
      </div>
    </div>
  </section>
</template>

<style scoped>
.desktop-group-panel {
  position: absolute;
  top: 50%;
  left: 50%;
  z-index: 35;
  display: flex;
  flex-direction: column;
  gap: 14px;
  width: min(600px, calc(100% - 48px));
  max-height: 62vh;
  padding: 18px;
  color: var(--lc-text);
  background: var(--lc-surface-raised);
  border: 1px solid var(--lc-border-strong);
  border-radius: 14px;
  box-shadow: var(--lc-shadow-pop);
  transform: translate(-50%, -50%);
}

.desktop-group-panel-header {
  display: flex;
  align-items: center;
  gap: 12px;
}

.desktop-group-panel-glyph {
  flex: none;
  font-size: 22px;
}

.desktop-group-panel-heading {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.desktop-group-panel-title {
  margin: 0;
  overflow: hidden;
  font-size: 15px;
  font-weight: 600;
  color: var(--lc-text-strong);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.desktop-group-panel-count {
  font-size: 12px;
  color: var(--lc-text-3);
}

.desktop-group-panel-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  color: var(--lc-text-2);
  font-size: 18px;
  line-height: 1;
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--lc-radius);
  cursor: pointer;
}

.desktop-group-panel-close:hover {
  background: var(--lc-surface-sunken);
  border-color: var(--lc-border);
}

.desktop-group-panel-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(92px, 1fr));
  gap: 10px;
  overflow-y: auto;
}

.desktop-group-app {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 12px 4px;
  color: var(--lc-text);
  font: inherit;
  background: var(--lc-surface);
  border: 1px solid var(--lc-border);
  border-radius: 12px;
  cursor: default;
  transition:
    background 0.14s ease,
    border-color 0.14s ease;
}

.desktop-group-app:hover {
  background: var(--lc-surface-sunken);
  border-color: var(--lc-border-strong);
}

.desktop-group-app.is-dragging {
  opacity: 0.5;
}

.desktop-group-app.is-drop-before {
  box-shadow: -3px 0 0 0 var(--lc-signal);
}

.desktop-group-app.is-drop-after {
  box-shadow: 3px 0 0 0 var(--lc-signal);
}

.desktop-group-app:focus-visible {
  outline: 2px solid var(--lc-signal);
  outline-offset: 2px;
}

.desktop-group-app-glyph {
  font-size: 22px;
}

.desktop-group-app-label {
  max-width: 100%;
  overflow: hidden;
  font-size: 12px;
  line-height: 1.25;
  text-align: center;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.desktop-group-panel-empty {
  padding: 26px 12px;
  color: var(--lc-text-3);
  font-size: 13px;
  text-align: center;
  background: var(--lc-surface-sunken);
  border: 1px dashed var(--lc-border);
  border-radius: 10px;
}

.desktop-group-panel-hint {
  font-size: 11px;
  color: var(--lc-text-faint);
}

.desktop-group-panel-menu {
  min-width: 140px;
}
</style>
