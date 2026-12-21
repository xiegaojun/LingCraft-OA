<script setup lang="ts">
import { computed } from 'vue';

/** 桌面分组右键菜单：打开分组面板 / 编辑名称图标排序 / 删除分组（应用回到桌面，不删菜单） */
const props = defineProps<{
  x: number;
  y: number;
}>();

const emit = defineEmits<{
  (e: 'open'): void;
  (e: 'edit'): void;
  (e: 'remove'): void;
}>();

const menuStyle = computed(() => {
  const width = 168;
  const height = 132;
  const left = Math.max(8, Math.min(props.x, window.innerWidth - width - 8));
  const top = Math.max(8, Math.min(props.y, window.innerHeight - height - 8));
  return { left: `${left}px`, top: `${top}px` };
});
</script>

<template>
  <div
    class="desktop-context-menu desktop-group-context-menu"
    data-testid="desktop-group-context-menu"
    role="menu"
    :style="menuStyle"
    @pointerdown.stop
    @contextmenu.prevent.stop
  >
    <div class="ctx-item" role="menuitem" data-testid="group-ctx-open" @click="emit('open')">
      <span>打开</span>
    </div>
    <div class="ctx-item" role="menuitem" data-testid="group-ctx-edit" @click="emit('edit')">
      <span>编辑</span>
    </div>
    <div class="ctx-item" role="menuitem" data-testid="group-ctx-delete" @click="emit('remove')">
      <span>删除</span>
    </div>
  </div>
</template>
