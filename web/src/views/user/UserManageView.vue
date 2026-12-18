<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { ApiError } from '@/api/http';
import {
  batchDeleteUsers,
  createUser,
  deleteUser,
  fetchUserOptions,
  fetchUsers,
  resetUserPassword,
  updateUser,
} from '@/api/users';
import ListPagination from '@/components/ListPagination.vue';
import ListSelectionBar from '@/components/ListSelectionBar.vue';
import { usePagedList } from '@/composables/usePagedList';
import type { DeptTreeNode, MenuItem, RoleOption, UserItem } from '@/types/api';

/** 用户管理页面：在「用户管理」内置菜单的窗口中渲染 */
defineProps<{
  menu: MenuItem;
}>();

interface DeptOption {
  id: number;
  label: string;
}

function flattenDepts(nodes: DeptTreeNode[], depth = 0, out: Array<{ node: DeptTreeNode; depth: number }> = []) {
  for (const node of nodes) {
    out.push({ node, depth });
    flattenDepts(node.children ?? [], depth + 1, out);
  }
  return out;
}

const deptTree = ref<DeptTreeNode[]>([]);
const roleOptions = ref<RoleOption[]>([]);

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

/** 部门下拉选项（树形缩进展示；0 表示不分配部门） */
const deptOptions = computed<DeptOption[]>(() =>
  flattenDepts(deptTree.value).map(({ node, depth }) => ({
    id: node.id,
    label: `${'　'.repeat(depth)}${depth > 0 ? '└ ' : ''}${node.name}`,
  })),
);

async function loadOptions(): Promise<void> {
  try {
    const options = await fetchUserOptions();
    deptTree.value = options.depts;
    roleOptions.value = options.roles;
  } catch {
    // 部门/角色候选项加载失败不阻断用户列表展示
  }
}

/** 用户列表与部门/角色候选项一并刷新 */
async function reloadAll(): Promise<void> {
  await Promise.all([load(), loadOptions()]);
}

onMounted(() => {
  void reloadAll();
});

// ---------- 新增 / 编辑 ----------

type DialogMode = 'create' | 'edit';

const dialogVisible = ref(false);
const dialogMode = ref<DialogMode>('create');
const editing = ref<UserItem | null>(null);
const formError = ref('');
const saving = ref(false);
/** deptId 为 0 表示不分配部门（提交时转换为 null）；roleIds 可多选（权限取并集） */
const form = reactive<{
  username: string;
  name: string;
  password: string;
  deptId: number;
  phone: string;
  email: string;
  roleIds: number[];
}>({
  username: '',
  name: '',
  password: '',
  deptId: 0,
  phone: '',
  email: '',
  roleIds: [],
});

const isEditingSuperAdmin = computed(() => dialogMode.value === 'edit' && Boolean(editing.value?.isSuperAdmin));
const dialogTitle = computed(() => (dialogMode.value === 'create' ? '新增用户' : '编辑用户'));

function openCreate(): void {
  dialogMode.value = 'create';
  editing.value = null;
  formError.value = '';
  form.username = '';
  form.name = '';
  form.password = '';
  form.deptId = 0;
  form.phone = '';
  form.email = '';
  form.roleIds = [];
  dialogVisible.value = true;
}

function openEdit(user: UserItem): void {
  dialogMode.value = 'edit';
  editing.value = user;
  formError.value = '';
  form.username = user.username;
  form.name = user.name;
  form.password = '';
  form.deptId = user.deptId ?? 0;
  form.phone = user.phone ?? '';
  form.email = user.email ?? '';
  form.roleIds = [...user.roleIds];
  dialogVisible.value = true;
}

async function handleSubmit(): Promise<void> {
  if (saving.value) {
    return;
  }
  formError.value = '';
  const deptId = form.deptId === 0 ? null : form.deptId;
  saving.value = true;
  try {
    if (dialogMode.value === 'create') {
      await createUser({
        username: form.username.trim(),
        name: form.name.trim(),
        password: form.password,
        deptId,
        phone: form.phone.trim(),
        email: form.email.trim(),
        roleIds: [...form.roleIds],
      });
      ElMessage.success('用户已创建');
    } else if (editing.value) {
      await updateUser(editing.value.id, {
        username: form.username.trim(),
        name: form.name.trim(),
        deptId,
        phone: form.phone.trim(),
        email: form.email.trim(),
        roleIds: [...form.roleIds],
      });
      ElMessage.success('用户已保存');
    }
    dialogVisible.value = false;
    await reloadAll();
  } catch (error) {
    // 账号重复等业务错误在对话框内明确提示，不关闭对话框
    formError.value = error instanceof ApiError ? error.message : '保存失败，请稍后重试';
  } finally {
    saving.value = false;
  }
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
    await reloadAll();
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
    await reloadAll();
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
      `确定删除选中的 ${ids.length} 个用户吗？删除后将同时清理其角色关联与部门负责人引用。`,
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
    await loadOptions();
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
          placeholder="搜索账号/姓名/手机/邮箱"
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
          type="danger"
          size="small"
          :disabled="selectedCount === 0"
          data-testid="user-batch-delete-btn"
          @click="handleBatchDelete"
        >
          批量删除
        </el-button>
        <el-button type="primary" size="small" data-testid="user-create-btn" @click="openCreate">新增用户</el-button>
      </div>
    </header>

    <div v-if="loadError" class="manage-error" data-testid="user-load-error">
      <span>{{ loadError }}</span>
      <el-button size="small" type="primary" @click="reloadAll">重新加载</el-button>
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
        <el-table-column type="selection" width="44" :selectable="isUserSelectable" />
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
        <el-table-column prop="name" label="姓名" min-width="96" show-overflow-tooltip />
        <el-table-column label="部门" min-width="92" show-overflow-tooltip>
          <template #default="{ row }">
            <span v-if="row.deptName">{{ row.deptName }}</span>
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
        <el-table-column label="状态" width="76" align="center">
          <template #default="{ row }">
            <el-tag size="small" :type="row.status === 'enabled' ? 'success' : 'danger'" data-testid="user-status-tag">
              {{ row.status === 'enabled' ? '启用' : '停用' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="220" align="center" fixed="right">
          <template #default="{ row }">
            <div class="row-actions">
              <el-button size="small" link type="primary" data-testid="user-edit-btn" @click="openEdit(row)">
                编辑
              </el-button>
              <el-button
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
                size="small"
                link
                type="primary"
                data-testid="user-reset-pwd-btn"
                @click="openResetPassword(row)"
              >
                重置密码
              </el-button>
              <el-button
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
        <ListSelectionBar :count="selectedCount" testid="user" @clear="clearSelection" />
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

    <el-dialog
      v-model="dialogVisible"
      :title="dialogTitle"
      width="500px"
      :close-on-click-modal="false"
      append-to-body
      destroy-on-close
    >
      <el-alert
        v-if="formError"
        :title="formError"
        type="error"
        :closable="false"
        show-icon
        class="dialog-error"
        data-testid="user-form-error"
      />
      <el-form label-width="84px" data-testid="user-form" @submit.prevent>
        <el-form-item label="账号" required>
          <el-input
            v-model="form.username"
            placeholder="请输入账号"
            maxlength="64"
            :disabled="isEditingSuperAdmin"
            autocomplete="off"
            data-testid="user-form-username"
          />
        </el-form-item>
        <el-form-item label="姓名" required>
          <el-input
            v-model="form.name"
            placeholder="请输入姓名"
            maxlength="64"
            autocomplete="off"
            data-testid="user-form-name"
          />
        </el-form-item>
        <el-form-item v-if="dialogMode === 'create'" label="密码" required>
          <el-input
            v-model="form.password"
            type="password"
            show-password
            placeholder="6-64 个字符"
            maxlength="64"
            autocomplete="new-password"
            data-testid="user-form-password"
          />
        </el-form-item>
        <el-form-item label="部门">
          <el-select v-model="form.deptId" class="dialog-select" data-testid="user-form-dept">
            <el-option label="不分配部门" :value="0" />
            <el-option v-for="option in deptOptions" :key="option.id" :label="option.label" :value="option.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="角色">
          <el-select
            v-model="form.roleIds"
            class="dialog-select"
            multiple
            collapse-tags
            collapse-tags-tooltip
            placeholder="可分配多个角色（权限取并集）"
            data-testid="user-form-roles"
          >
            <el-option v-for="role in roleOptions" :key="role.id" :label="role.name" :value="role.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="手机">
          <el-input
            v-model="form.phone"
            placeholder="选填"
            maxlength="32"
            autocomplete="off"
            data-testid="user-form-phone"
          />
        </el-form-item>
        <el-form-item label="邮箱">
          <el-input
            v-model="form.email"
            placeholder="选填"
            maxlength="128"
            autocomplete="off"
            data-testid="user-form-email"
          />
        </el-form-item>
        <p v-if="isEditingSuperAdmin" class="dialog-hint">
          内置超管 admin 不可修改账号、不可停用、不可删除；admin 绕过所有权限校验，不受角色限制。
        </p>
        <p v-else class="dialog-hint">
          账号全局唯一；停用后该用户无法登录。已停用用户可在此重新启用；用户权限为其全部角色权限的并集。
        </p>
      </el-form>
      <template #footer>
        <el-button data-testid="user-form-cancel" @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" data-testid="user-form-submit" @click="handleSubmit"
          >保存</el-button
        >
      </template>
    </el-dialog>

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

.user-roles-cell {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 4px;
}

.user-role-tag {
  margin: 0;
}

.dialog-hint {
  margin-left: 84px;
}
</style>
