<script setup lang="ts">
import { computed, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { ApiError } from '@/api/http';
import { resetUserPassword, updateUser } from '@/api/users';
import UserTable from '@/components/UserTable.vue';
import { useAuthStore } from '@/stores/auth';
import type { MenuItem, UserItem } from '@/types/api';
import UserFormDialog from './UserFormDialog.vue';

/**
 * 用户管理页面：在「用户管理」内置菜单的窗口中渲染，列表由全局 UserTable 渲染；
 * 新增/编辑在用户表单弹窗中完成（选角色为弹窗内嵌角色表格）；操作按钮按用户管理固定按钮权限显隐。
 */
const props = defineProps<{
  menu: MenuItem;
}>();

const auth = useAuthStore();
const userTableRef = ref<{ reload: () => Promise<void> } | null>(null);

const canAdd = computed(() => auth.hasMenuButton(props.menu.id, 'add'));
const canEdit = computed(() => auth.hasMenuButton(props.menu.id, 'edit'));
const canToggleStatus = computed(() => auth.hasMenuButton(props.menu.id, 'toggleStatus'));
const canResetPassword = computed(() => auth.hasMenuButton(props.menu.id, 'resetPassword'));
const canDelete = computed(() => auth.hasMenuButton(props.menu.id, 'delete'));

// ---------- 新增 / 编辑（用户表单弹窗） ----------

const userFormVisible = ref(false);
const editingUser = ref<UserItem | null>(null);

function openCreate(): void {
  editingUser.value = null;
  userFormVisible.value = true;
}

function openEdit(user: UserItem): void {
  editingUser.value = user;
  userFormVisible.value = true;
}

async function handleUserSaved(): Promise<void> {
  await userTableRef.value?.reload();
}

// ---------- 启用 / 停用 ----------

async function handleToggleStatus(user: UserItem): Promise<void> {
  if (user.isSuperAdmin && user.status === 'enabled') {
    return;
  }
  const nextStatus = user.status === 'enabled' ? 'disabled' : 'enabled';
  try {
    await updateUser(user.id, { status: nextStatus });
    ElMessage.success(nextStatus === 'disabled' ? `用户「${user.name}」已停用` : `用户「${user.name}」已启用`);
    await userTableRef.value?.reload();
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '操作失败，请稍后重试');
  }
}

// ---------- 重置密码 ----------

const resetDialogVisible = ref(false);
const resetTarget = ref<UserItem | null>(null);
const resetError = ref('');
const resetSaving = ref(false);
const resetPasswordInput = ref('');

function openResetPassword(user: UserItem): void {
  resetTarget.value = user;
  resetPasswordInput.value = '';
  resetError.value = '';
  resetDialogVisible.value = true;
}

async function handleResetSubmit(): Promise<void> {
  if (resetSaving.value || !resetTarget.value) {
    return;
  }
  resetError.value = '';
  resetSaving.value = true;
  try {
    await resetUserPassword(resetTarget.value.id, resetPasswordInput.value);
    ElMessage.success('密码已重置');
    resetDialogVisible.value = false;
  } catch (error) {
    resetError.value = error instanceof ApiError ? error.message : '重置失败，请稍后重试';
  } finally {
    resetSaving.value = false;
  }
}
</script>

<template>
  <div class="manage-page" data-testid="user-manage-page">
    <UserTable
      ref="userTableRef"
      :can-add="canAdd"
      :can-edit="canEdit"
      :can-toggle-status="canToggleStatus"
      :can-reset-password="canResetPassword"
      :can-delete="canDelete"
      @create="openCreate"
      @edit="openEdit"
      @toggle-status="handleToggleStatus"
      @reset-password="openResetPassword"
    />

    <UserFormDialog v-model="userFormVisible" :user="editingUser" @saved="handleUserSaved" />

    <el-dialog
      v-model="resetDialogVisible"
      title="重置密码"
      width="440px"
      :close-on-click-modal="false"
      append-to-body
      destroy-on-close
    >
      <el-alert
        v-if="resetError"
        :title="resetError"
        type="error"
        :closable="false"
        show-icon
        class="dialog-error"
        data-testid="reset-pwd-error"
      />
      <el-form label-width="84px" data-testid="reset-pwd-form" @submit.prevent>
        <el-form-item label="用户">
          <span>{{ resetTarget ? `${resetTarget.name}（${resetTarget.username}）` : '' }}</span>
        </el-form-item>
        <el-form-item label="新密码" required>
          <el-input
            v-model="resetPasswordInput"
            type="password"
            show-password
            placeholder="6-64 个字符"
            maxlength="64"
            autocomplete="new-password"
            data-testid="reset-pwd-input"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button data-testid="reset-pwd-cancel" @click="resetDialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="resetSaving" data-testid="reset-pwd-submit" @click="handleResetSubmit">
          确定
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>
