<script setup lang="ts">
import { computed, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { ApiError } from '@/api/http';
import { useDesktopStore, type SortMode, type ViewMode } from '@/stores/desktop';

const props = defineProps<{
  x: number;
  y: number;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'refresh'): void;
  (e: 'add-group'): void;
}>();

const store = useDesktopStore();
const openSub = ref<'sort' | 'view' | null>(null);

const appManageMenu = computed(() => store.menus.find((menu) => menu.code === 'app-manage'));

const menuStyle = computed(() => {
  const width = 216;
  const height = 340;
  const left = Math.max(8, Math.min(props.x, window.innerWidth - width - 8));
  const top = Math.max(8, Math.min(props.y, window.innerHeight - height - 8));
  return { left: `${left}px`, top: `${top}px` };
});

function handleRefresh(): void {
  emit('close');
  // 由桌面视图统一驱动刷新加载动效与错误重试态（失败时不再静默忽略）
  emit('refresh');
}

function applySort(mode: SortMode): void {
  void store.setSortMode(mode).catch((error: unknown) => {
    ElMessage.error(error instanceof ApiError ? error.message : '排序方式保存失败，请稍后重试');
  });
  emit('close');
}

function applyView(mode: ViewMode): void {
  store.setViewMode(mode);
  emit('close');
}

function openAppManage(): void {
  const menu = appManageMenu.value;
  emit('close');
  if (menu) {
    store.openMenu(menu.id);
  }
}

function addGroup(): void {
  emit('close');
  emit('add-group');
}
</script>

<template>
  <div
    class="desktop-context-menu"
    data-testid="desktop-context-menu"
    role="menu"
    :style="menuStyle"
    @pointerdown.stop
    @contextmenu.prevent
  >
    <div class="ctx-item" role="menuitem" data-testid="ctx-refresh" @mouseenter="openSub = null" @click="handleRefresh">
      <span>刷新</span>
    </div>

    <div
      class="ctx-item ctx-has-sub"
      :class="{ 'is-open': openSub === 'sort' }"
      role="menuitem"
      aria-haspopup="menu"
      data-testid="ctx-sort"
      @mouseenter="openSub = 'sort'"
      @click="openSub = openSub === 'sort' ? null : 'sort'"
    >
      <span>排序方式</span>
      <span class="ctx-arrow" aria-hidden="true">▸</span>
      <div v-show="openSub === 'sort'" class="ctx-submenu" role="menu" data-testid="ctx-sort-submenu">
        <div
          class="ctx-item ctx-option"
          :class="{ 'is-checked': store.sortMode === 'default' }"
          role="menuitemradio"
          :aria-checked="store.sortMode === 'default'"
          data-testid="ctx-sort-default"
          @mouseenter="openSub = 'sort'"
          @click.stop="applySort('default')"
        >
          <span class="ctx-check" aria-hidden="true">{{ store.sortMode === 'default' ? '✓' : '' }}</span>
          <span>默认排序</span>
        </div>
        <div
          class="ctx-item ctx-option"
          :class="{ 'is-checked': store.sortMode === 'custom' }"
          role="menuitemradio"
          :aria-checked="store.sortMode === 'custom'"
          data-testid="ctx-sort-custom"
          @mouseenter="openSub = 'sort'"
          @click.stop="applySort('custom')"
        >
          <span class="ctx-check" aria-hidden="true">{{ store.sortMode === 'custom' ? '✓' : '' }}</span>
          <span>手动排序</span>
        </div>
        <div
          class="ctx-item ctx-option"
          :class="{ 'is-checked': store.sortMode === 'name' }"
          role="menuitemradio"
          :aria-checked="store.sortMode === 'name'"
          data-testid="ctx-sort-name"
          @mouseenter="openSub = 'sort'"
          @click.stop="applySort('name')"
        >
          <span class="ctx-check" aria-hidden="true">{{ store.sortMode === 'name' ? '✓' : '' }}</span>
          <span>名称</span>
        </div>
        <div
          class="ctx-item ctx-option"
          :class="{ 'is-checked': store.sortMode === 'type' }"
          role="menuitemradio"
          :aria-checked="store.sortMode === 'type'"
          data-testid="ctx-sort-type"
          @mouseenter="openSub = 'sort'"
          @click.stop="applySort('type')"
        >
          <span class="ctx-check" aria-hidden="true">{{ store.sortMode === 'type' ? '✓' : '' }}</span>
          <span>类型</span>
        </div>
      </div>
    </div>

    <div
      class="ctx-item ctx-has-sub"
      :class="{ 'is-open': openSub === 'view' }"
      role="menuitem"
      aria-haspopup="menu"
      data-testid="ctx-view"
      @mouseenter="openSub = 'view'"
      @click="openSub = openSub === 'view' ? null : 'view'"
    >
      <span>显示方式</span>
      <span class="ctx-arrow" aria-hidden="true">▸</span>
      <div v-show="openSub === 'view'" class="ctx-submenu" role="menu" data-testid="ctx-view-submenu">
        <div
          class="ctx-item ctx-option"
          :class="{ 'is-checked': store.viewMode === 'large' }"
          role="menuitemradio"
          :aria-checked="store.viewMode === 'large'"
          data-testid="ctx-view-large"
          @mouseenter="openSub = 'view'"
          @click.stop="applyView('large')"
        >
          <span class="ctx-check" aria-hidden="true">{{ store.viewMode === 'large' ? '✓' : '' }}</span>
          <span>大图标</span>
        </div>
        <div
          class="ctx-item ctx-option"
          :class="{ 'is-checked': store.viewMode === 'small' }"
          role="menuitemradio"
          :aria-checked="store.viewMode === 'small'"
          data-testid="ctx-view-small"
          @mouseenter="openSub = 'view'"
          @click.stop="applyView('small')"
        >
          <span class="ctx-check" aria-hidden="true">{{ store.viewMode === 'small' ? '✓' : '' }}</span>
          <span>小图标</span>
        </div>
      </div>
    </div>

    <div class="ctx-item" role="menuitem" data-testid="ctx-add-group" @mouseenter="openSub = null" @click="addGroup">
      <span>新增分组</span>
    </div>

    <div class="ctx-divider" role="separator" />

    <div
      class="ctx-item"
      :class="{ 'is-disabled': !appManageMenu }"
      role="menuitem"
      data-testid="ctx-open-app-manage"
      @mouseenter="openSub = null"
      @click="openAppManage"
    >
      <span>打开应用管理</span>
    </div>
  </div>
</template>
