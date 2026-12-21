<script setup lang="ts">
import { computed, ref } from 'vue';
import UserTable from '@/components/UserTable.vue';
import { useAuthStore } from '@/stores/auth';
import { useDesktopStore } from '@/stores/desktop';
import type { DeptTreeNode } from '@/types/api';
import UserFormDialog from '@/views/user/UserFormDialog.vue';

/**
 * 组织架构部门用户弹窗（票 #49）：内嵌全局 UserTable 按部门过滤用户（主部门或任一所属部门为该部门，含兼任），
 * 支持搜索与分页；工具栏「新增用户」打开用户表单并预填该部门为主部门；
 * 行操作仅保留「删除」（按用户管理删除固定按钮权限控制显隐，服务端同样校验）；
 * 新增/删除后通知父组件刷新部门用户数。
 */
const props = defineProps<{
  modelValue: boolean;
  dept: DeptTreeNode | null;
}>();

const emit = defineEmits<{
  (e: 'update:modelValue', visible: boolean): void;
  (e: 'changed'): void;
}>();

const auth = useAuthStore();
const desktop = useDesktopStore();
const userTableRef = ref<{ reload: () => Promise<void> } | null>(null);
const userFormVisible = ref(false);

const userManageMenuId = computed(() => desktop.menus.find((menu) => menu.code === 'user-manage')?.id ?? null);
/** 删除按用户管理删除固定按钮权限控制显隐（无权限不显示；服务端同样校验） */
const canDeleteUser = computed(
  () => userManageMenuId.value !== null && auth.hasMenuButton(userManageMenuId.value, 'delete'),
);
const dialogTitle = computed(() => (props.dept ? `部门用户：${props.dept.name}` : '部门用户'));

function openCreateUser(): void {
  userFormVisible.value = true;
}

async function handleUserSaved(): Promise<void> {
  await userTableRef.value?.reload();
  emit('changed');
}

function handleUserDeleted(): void {
  emit('changed');
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    :title="dialogTitle"
    width="1120px"
    top="6vh"
    :close-on-click-modal="false"
    append-to-body
    destroy-on-close
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div v-if="dept" class="dept-users-dialog-body" data-testid="org-users-dialog">
      <UserTable
        :key="dept.id"
        ref="userTableRef"
        mode="dept"
        testid="org-users"
        :dept-id="dept.id"
        :can-add="true"
        :can-delete="canDeleteUser"
        @create="openCreateUser"
        @deleted="handleUserDeleted"
      />
    </div>
    <UserFormDialog
      v-model="userFormVisible"
      :user="null"
      :prefill-dept-id="dept?.id ?? null"
      @saved="handleUserSaved"
    />
  </el-dialog>
</template>

<style scoped>
.dept-users-dialog-body {
  min-height: 200px;
}
</style>
