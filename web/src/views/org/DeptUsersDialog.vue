<script setup lang="ts">
import { computed, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { addDeptMembers } from '@/api/depts';
import { ApiError } from '@/api/http';
import UserTable from '@/components/UserTable.vue';
import UserPickerDialog from '@/components/pickers/UserPickerDialog.vue';
import { useAuthStore } from '@/stores/auth';
import { useDesktopStore } from '@/stores/desktop';
import type { DeptTreeNode } from '@/types/api';
import { menuButtonCode } from '@/utils/button';

/**
 * 组织架构部门成员弹窗（票 #69 成员关系模型，替代 #49 建号/删号）：
 * - 顶部「添加用户」打开远程 UserPickerDialog（排除已属本部门成员），确认后批量写入部门成员关系；
 * - 行操作「移除」只解除部门成员关系不删账号（见 UserTable dept 模式）；
 * - 可见与可用只按组织架构固定按钮 `user`（menu:<orgMenuId>:user）权限，不依赖用户管理 add/delete；
 * - 每次变更：弹窗内部只 reload 一次列表，同时 emit changed 一次让父页只刷新部门树计数。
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
const pickerVisible = ref(false);
const adding = ref(false);

const orgMenuId = computed(() => desktop.menus.find((menu) => menu.code === 'org-manage')?.id ?? null);
const canManageMembers = computed(
  () => orgMenuId.value !== null && auth.hasButton(menuButtonCode(orgMenuId.value, 'user')),
);
const dialogTitle = computed(() => (props.dept ? `部门用户：${props.dept.name}` : '部门用户'));
const pickerTitle = computed(() => (props.dept ? `添加用户到「${props.dept.name}」` : '添加用户'));

function openMemberPicker(): void {
  pickerVisible.value = true;
}

async function handleMemberPickerConfirm(ids: number[]): Promise<void> {
  if (!props.dept || ids.length === 0 || adding.value) {
    return;
  }
  adding.value = true;
  try {
    await addDeptMembers(props.dept.id, ids);
    ElMessage.success('部门成员已添加');
    await userTableRef.value?.reload();
    emit('changed');
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '添加部门成员失败，请稍后重试');
  } finally {
    adding.value = false;
  }
}

function handleMemberRemoved(): void {
  // UserTable 内部已完成一次列表 reload，这里只通知父页刷新部门树 userCount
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
        :can-add="canManageMembers"
        :can-delete="canManageMembers"
        @create="openMemberPicker"
        @deleted="handleMemberRemoved"
      />
    </div>
    <UserPickerDialog
      v-model="pickerVisible"
      :title="pickerTitle"
      :selected-ids="[]"
      :multiple="true"
      :exclude-dept-id="dept?.id ?? undefined"
      :disable-disabled="true"
      :confirm-loading="adding"
      testid="dept-member-picker"
      @confirm="handleMemberPickerConfirm"
    />
  </el-dialog>
</template>

<style scoped>
.dept-users-dialog-body {
  min-height: 200px;
}
</style>
