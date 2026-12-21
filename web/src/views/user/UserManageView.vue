<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { ApiError } from '@/api/http';
import { batchDeleteUsers, deleteUser, fetchUsers, resetUserPassword, updateUser } from '@/api/users';
import ListPagination from '@/components/ListPagination.vue';
import ListSelectionBar from '@/components/ListSelectionBar.vue';
import { usePagedList } from '@/composables/usePagedList';
import { useAuthStore } from '@/stores/auth';
import type { MenuItem, UserItem } from '@/types/api';
import UserFormDialog from './UserFormDialog.vue';

/** 用户管理页面：在「用户管理」内置菜单的窗口中渲染；操作按钮按用户管理固定按钮权限显隐 */
const props = defineProps<{
  menu: MenuItem;
}>();

const auth = useAuthStore();
const canAdd = computed(() => auth.hasMenuButton(props.menu.id, 'add'));
const canEdit = computed(() => auth.hasMenuButton(props.menu.id, 'edit'));
const canToggleStatus = computed(() => auth.hasMenuButton(props.menu.id, 'toggleStatus'));
const canResetPassword = computed(() => auth.hasMenuButton(props.menu.id, 'resetPassword'));
const canDelete = computed(() => auth.hasMenuButton(props.menu.id, 'delete'));

const {
  items: users,
  total,
  page,
  pageSize,
  keywordInput,
  loading,
  loadError,
  setTableRef,
  selectedCount,
  selectedIds,
  load,
  search,
  reset,
  handlePageChange,
  handlePageSizeChange,
  handleSelectionChange,
  clearSelection,
  reloadAfterBatchDelete,
} = usePagedList<UserItem>((query) => fetchUsers(query), '用户加载失败，请稍后重试');

/** 内置超管 admin 不可删除，禁用勾选 */
function isUserSelectable(row: UserItem): boolean {
  return !row.isSuperAdmin;
}

onMounted(() => {
  void load();
});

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
  await load();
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
    await load();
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

// ---------- 删除 ----------

async function handleDelete(user: UserItem): Promise<void> {
  if (user.isSuperAdmin) {
    return;
  }
  try {
    await ElMessageBox.confirm(`确定删除用户「${user.name}（${user.username}）」吗？`, '删除用户', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    });
  } catch {
    return;
  }
  try {
    await deleteUser(user.id);
    ElMessage.success('用户已删除');
    await load();
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '删除失败，请稍后重试');
  }
}

/** 批量删除选中用户：整批原子，任一不可删则整批失败并提示具体原因 */
async function handleBatchDelete(): Promise<void> {
  const ids = [...selectedIds.value];
  if (ids.length === 0) {
    return;
  }
  try {
    await ElMessageBox.confirm(
      `确定删除选中的 ${ids.length} 个用户吗？删除后将同时清理其角色关联、部门关系与部门负责人引用。`,
      '批量删除用户',
      {
        type: 'warning',
        confirmButtonText: '删除',
        cancelButtonText: '取消',
      },
    );
  } catch {
    return;
  }
  try {
    await batchDeleteUsers(ids);
    ElMessage.success('已删除选中的用户');
    await reloadAfterBatchDelete(ids.length);
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '删除失败，请稍后重试');
  }
}
</script>

<template>
  <div class="manage-page" data-testid="user-manage-page">
    <header class="manage-toolbar">
      <div class="manage-toolbar-left">
        <el-input
          v-model="keywordInput"
          class="manage-search"
          placeholder="搜索账号/姓名/手机/邮箱/部门"
          clearable
          size="small"
          autocomplete="off"
          data-testid="user-search-input"
          @keyup.enter="search"
        />
        <el-button size="small" data-testid="user-search-btn" @click="search">搜索</el-button>
        <el-button size="small" data-testid="user-reset-btn" @click="reset()">重置</el-button>
      </div>
      <div class="manage-toolbar-right">
        <el-button
          v-if="canDelete"
          type="danger"
          size="small"
          :disabled="selectedCount === 0"
          data-testid="user-batch-delete-btn"
          @click="handleBatchDelete"
        >
          批量删除
        </el-button>
        <el-button v-if="canAdd" type="primary" size="small" data-testid="user-create-btn" @click="openCreate">
          新增用户
        </el-button>
      </div>
    </header>

    <div v-if="loadError" class="manage-error" data-testid="user-load-error">
      <span>{{ loadError }}</span>
      <el-button size="small" type="primary" @click="load">重新加载</el-button>
    </div>

    <template v-else>
      <el-table
        :ref="setTableRef"
        v-loading="loading"
        :data="users"
        row-key="id"
        size="small"
        border
        empty-text="暂无匹配的用户"
        data-testid="user-table"
        @selection-change="handleSelectionChange"
      >
        <el-table-column v-if="canDelete" type="selection" width="44" :selectable="isUserSelectable" />
        <el-table-column prop="name" label="姓名" min-width="96" show-overflow-tooltip />
        <el-table-column label="账号" min-width="112" show-overflow-tooltip>
          <template #default="{ row }">
            <span class="user-username">{{ row.username }}</span>
            <el-tag
              v-if="row.isSuperAdmin"
              size="small"
              type="warning"
              class="user-admin-tag"
              title="内置超管不可删除，不可勾选批量删除"
              >超管</el-tag
            >
          </template>
        </el-table-column>
        <el-table-column label="部门" min-width="130" show-overflow-tooltip>
          <template #default="{ row }">
            <span v-if="row.deptNames.length" class="user-depts-cell" data-testid="user-depts-cell">
              <el-tag
                v-for="(deptName, index) in row.deptNames"
                :key="`${deptName}-${index}`"
                size="small"
                :type="row.primaryDeptId && row.deptIds[index] === row.primaryDeptId ? 'warning' : 'info'"
                class="user-dept-tag"
              >
                {{ deptName }}{{ row.primaryDeptId && row.deptIds[index] === row.primaryDeptId ? '（主）' : '' }}
              </el-tag>
            </span>
            <span v-else class="user-empty-cell">—</span>
          </template>
        </el-table-column>
        <el-table-column label="角色" min-width="120" show-overflow-tooltip>
          <template #default="{ row }">
            <span v-if="row.roleNames.length" class="user-roles-cell" data-testid="user-roles-cell">
              <el-tag v-for="roleName in row.roleNames" :key="roleName" size="small" type="info" class="user-role-tag">
                {{ roleName }}
              </el-tag>
            </span>
            <span v-else class="user-empty-cell">—</span>
          </template>
        </el-table-column>
        <el-table-column label="手机" min-width="112" show-overflow-tooltip>
          <template #default="{ row }">
            <span v-if="row.phone">{{ row.phone }}</span>
            <span v-else class="user-empty-cell">—</span>
          </template>
        </el-table-column>
        <el-table-column label="身份证号" min-width="160" show-overflow-tooltip>
          <template #default="{ row }">
            <span v-if="row.idCard" data-testid="user-idcard-cell">{{ row.idCard }}</span>
            <span v-else class="user-empty-cell">—</span>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="76" align="center">
          <template #default="{ row }">
            <el-tag size="small" :type="row.status === 'enabled' ? 'success' : 'danger'" data-testid="user-status-tag">
              {{ row.status === 'enabled' ? '启用' : '停用' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="是否在线" width="90" align="center">
          <template #default="{ row }">
            <el-tag size="small" :type="row.online ? 'success' : 'info'" data-testid="user-online-tag">
              {{ row.online ? '在线' : '离线' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column
          v-if="canEdit || canToggleStatus || canResetPassword || canDelete"
          label="操作"
          width="220"
          align="center"
          fixed="right"
        >
          <template #default="{ row }">
            <div class="row-actions">
              <el-button
                v-if="canEdit"
                size="small"
                link
                type="primary"
                data-testid="user-edit-btn"
                @click="openEdit(row)"
              >
                编辑
              </el-button>
              <el-button
                v-if="canToggleStatus"
                size="small"
                link
                :type="row.status === 'enabled' ? 'warning' : 'success'"
                :disabled="row.isSuperAdmin && row.status === 'enabled'"
                :title="row.isSuperAdmin && row.status === 'enabled' ? '内置超管不可停用' : undefined"
                data-testid="user-toggle-btn"
                @click="handleToggleStatus(row)"
              >
                {{ row.status === 'enabled' ? '停用' : '启用' }}
              </el-button>
              <el-button
                v-if="canResetPassword"
                size="small"
                link
                type="primary"
                data-testid="user-reset-pwd-btn"
                @click="openResetPassword(row)"
              >
                重置密码
              </el-button>
              <el-button
                v-if="canDelete"
                size="small"
                link
                type="danger"
                :disabled="row.isSuperAdmin"
                :title="row.isSuperAdmin ? '内置超管不可删除' : undefined"
                data-testid="user-delete-btn"
                @click="handleDelete(row)"
              >
                删除
              </el-button>
            </div>
          </template>
        </el-table-column>
      </el-table>

      <footer class="list-footer">
        <ListSelectionBar v-if="canDelete" :count="selectedCount" testid="user" @clear="clearSelection" />
        <ListPagination
          :page="page"
          :page-size="pageSize"
          :total="total"
          testid="user"
          @page-change="handlePageChange"
          @size-change="handlePageSizeChange"
        />
      </footer>
    </template>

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

<style scoped>
.manage-search {
  width: 240px;
}

.user-username {
  font-weight: 600;
  color: var(--lc-text);
}

.user-admin-tag {
  margin-left: 6px;
}

.user-empty-cell {
  color: var(--lc-text-faint);
}

.user-depts-cell,
.user-roles-cell {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 4px;
}

.user-dept-tag,
.user-role-tag {
  margin: 0;
}
</style>
