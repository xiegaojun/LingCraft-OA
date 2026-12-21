<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import RoleTable from '@/components/RoleTable.vue';
import { useAuthStore } from '@/stores/auth';
import { useDesktopStore } from '@/stores/desktop';
import type { MenuItem, RoleItem } from '@/types/api';

/**
 * 角色管理列表页：在「角色管理」内置菜单的窗口中渲染，列表由全局 RoleTable 渲染；
 * 新增/编辑在当前窗口打开角色编辑子标签（完整权限树），保存成功后子标签自动关闭并刷新角色列表；
 * 操作按钮按角色管理固定按钮权限显隐。
 */
const props = defineProps<{
  menu: MenuItem;
}>();

const desktop = useDesktopStore();
const auth = useAuthStore();
const roleTableRef = ref<{ reload: () => Promise<void> } | null>(null);

const canAdd = computed(() => auth.hasMenuButton(props.menu.id, 'add'));
const canEdit = computed(() => auth.hasMenuButton(props.menu.id, 'edit'));
const canDelete = computed(() => auth.hasMenuButton(props.menu.id, 'delete'));

let unsubscribeSaved: (() => void) | null = null;

onMounted(() => {
  unsubscribeSaved = desktop.onTabSaved(props.menu.id, (detail) => {
    if (detail.kind === 'role-editor') {
      void roleTableRef.value?.reload();
    }
  });
});

onUnmounted(() => {
  unsubscribeSaved?.();
});

// ---------- 新增 / 编辑（窗口内子标签） ----------

function openCreate(): void {
  desktop.openDesignerTab(props.menu.id, 'role-editor');
}

function openEdit(role: RoleItem): void {
  desktop.openDesignerTab(props.menu.id, 'role-editor', {
    targetId: role.id,
    name: role.name,
    data: role,
  });
}
</script>

<template>
  <div class="manage-page" data-testid="role-manage-page">
    <RoleTable
      ref="roleTableRef"
      :can-add="canAdd"
      :can-edit="canEdit"
      :can-delete="canDelete"
      @create="openCreate"
      @edit="openEdit"
    />
  </div>
</template>
