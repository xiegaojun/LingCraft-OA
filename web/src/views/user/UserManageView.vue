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
import DeptPickerDialog from '@/components/pickers/DeptPickerDialog.vue';
import RolePickerDialog from '@/components/pickers/RolePickerDialog.vue';
import ListPagination from '@/components/ListPagination.vue';
import ListSelectionBar from '@/components/ListSelectionBar.vue';
import { usePagedList } from '@/composables/usePagedList';
import { useAuthStore } from '@/stores/auth';
import type { DeptTreeNode, MenuItem, RoleOption, UserItem } from '@/types/api';
import { isValidIdCard } from '@/utils/idcard';
import { nameToPinyin } from '@/utils/pinyin';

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

/** 部门 id → 名称（含全部层级） */
const deptNameById = computed<Map<number, string>>(() => {
  const map = new Map<number, string>();
  const walk = (nodes: DeptTreeNode[]): void => {
    for (const node of nodes) {
      map.set(node.id, node.name);
      walk(node.children ?? []);
    }
  };
  walk(deptTree.value);
  return map;
});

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
/** 账号是否被手动修改过：仅未手动修改时随姓名拼音联动 */
const usernameTouched = ref(false);
const form = reactive<{
  username: string;
  name: string;
  password: string;
  idCard: string;
  deptIds: number[];
  primaryDeptId: number | null;
  phone: string;
  email: string;
  roleIds: number[];
}>({
  username: '',
  name: '',
  password: '',
  idCard: '',
  deptIds: [],
  primaryDeptId: null,
  phone: '',
  email: '',
  roleIds: [],
});

const isEditingSuperAdmin = computed(() => dialogMode.value === 'edit' && Boolean(editing.value?.isSuperAdmin));
const dialogTitle = computed(() => (dialogMode.value === 'create' ? '新增用户' : '编辑用户'));

/** 姓名变更：新增且账号未手动修改时自动填为姓名全拼小写无声调（非汉字跳过） */
function handleNameInput(): void {
  if (dialogMode.value !== 'create' || usernameTouched.value) {
    return;
  }
  form.username = nameToPinyin(form.name);
}

function openCreate(): void {
  dialogMode.value = 'create';
  editing.value = null;
  formError.value = '';
  usernameTouched.value = false;
  form.username = '';
  form.name = '';
  form.password = '';
  form.idCard = '';
  form.deptIds = [];
  form.primaryDeptId = null;
  form.phone = '';
  form.email = '';
  form.roleIds = [];
  dialogVisible.value = true;
}

function openEdit(user: UserItem): void {
  dialogMode.value = 'edit';
  editing.value = user;
  formError.value = '';
  usernameTouched.value = true;
  form.username = user.username;
  form.name = user.name;
  form.password = '';
  form.idCard = user.idCard ?? '';
  form.deptIds = [...(user.deptIds ?? [])];
  form.primaryDeptId = user.primaryDeptId ?? user.deptId ?? null;
  if (form.primaryDeptId !== null && !form.deptIds.includes(form.primaryDeptId)) {
    form.primaryDeptId = form.deptIds[0] ?? null;
  }
  form.phone = user.phone ?? '';
  form.email = user.email ?? '';
  form.roleIds = [...user.roleIds];
  dialogVisible.value = true;
}

// 部门弹窗多选 + 主部门选择
const deptDialogVisible = ref(false);

function openDeptPicker(): void {
  deptDialogVisible.value = true;
}

function handleDeptConfirm(ids: number[]): void {
  form.deptIds = [...ids];
  if (form.primaryDeptId !== null && !form.deptIds.includes(form.primaryDeptId)) {
    form.primaryDeptId = form.deptIds[0] ?? null;
  }
  if (form.primaryDeptId === null && form.deptIds.length > 0) {
    form.primaryDeptId = form.deptIds[0];
  }
}

const primaryDeptOptions = computed(() =>
  form.deptIds.map((id) => ({ id, name: deptNameById.value.get(id) ?? `部门 #${id}` })),
);

function deptNameOf(id: number): string {
  return deptNameById.value.get(id) ?? `部门 #${id}`;
}

// 角色弹窗多选
const roleDialogVisible = ref(false);
const rolePickerOptions = computed(() => roleOptions.value.map((role) => ({ id: role.id, name: role.name })));
const selectedRoleNames = computed(() =>
  form.roleIds.map((id) => roleOptions.value.find((role) => role.id === id)?.name ?? `角色 #${id}`),
);

function openRolePicker(): void {
  roleDialogVisible.value = true;
}

function handleRoleConfirm(ids: number[]): void {
  form.roleIds = [...ids];
}

async function handleSubmit(): Promise<void> {
  if (saving.value) {
    return;
  }
  formError.value = '';
  const idCard = form.idCard.trim();
  if (idCard && !isValidIdCard(idCard)) {
    formError.value = '身份证号格式不正确';
    return;
  }
  const primaryDeptId =
    form.primaryDeptId !== null && form.deptIds.includes(form.primaryDeptId) ? form.primaryDeptId : null;
  const deptIds = [...form.deptIds];
  saving.value = true;
  try {
    if (dialogMode.value === 'create') {
      await createUser({
        username: form.username.trim(),
        name: form.name.trim(),
        password: form.password,
        idCard,
        deptIds,
        primaryDeptId,
        phone: form.phone.trim(),
        email: form.email.trim(),
        roleIds: [...form.roleIds],
      });
      ElMessage.success('用户已创建');
    } else if (editing.value) {
      await updateUser(editing.value.id, {
        username: form.username.trim(),
        name: form.name.trim(),
        idCard,
        deptIds,
        primaryDeptId,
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

    <el-dialog
      v-model="dialogVisible"
      :title="dialogTitle"
      width="560px"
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
        <el-form-item label="姓名" required>
          <el-input
            v-model="form.name"
            placeholder="请输入姓名"
            maxlength="64"
            autocomplete="off"
            data-testid="user-form-name"
            @input="handleNameInput"
          />
        </el-form-item>
        <el-form-item label="账号" required>
          <el-input
            v-model="form.username"
            placeholder="请输入账号（输入姓名可自动生成拼音）"
            maxlength="64"
            :disabled="isEditingSuperAdmin"
            autocomplete="off"
            data-testid="user-form-username"
            @input="usernameTouched = true"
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
        <el-form-item label="身份证号">
          <el-input
            v-model="form.idCard"
            placeholder="选填，18 位身份证号"
            maxlength="18"
            autocomplete="off"
            data-testid="user-form-idcard"
          />
        </el-form-item>
        <el-form-item label="部门">
          <div class="picker-field">
            <div class="picker-trigger" data-testid="user-form-dept" @click="openDeptPicker">
              <template v-if="form.deptIds.length > 0">
                <el-tag
                  v-for="id in form.deptIds"
                  :key="id"
                  size="small"
                  :type="id === form.primaryDeptId ? 'warning' : 'info'"
                  class="picker-tag"
                >
                  {{ deptNameOf(id) }}{{ id === form.primaryDeptId ? '（主）' : '' }}
                </el-tag>
              </template>
              <span v-else class="picker-placeholder">点击选择部门（可多选）</span>
            </div>
            <el-select
              v-if="form.deptIds.length > 0"
              v-model="form.primaryDeptId"
              class="primary-dept-select"
              clearable
              placeholder="主部门（可选）"
              data-testid="user-form-primary-dept"
            >
              <el-option
                v-for="option in primaryDeptOptions"
                :key="option.id"
                :label="option.name"
                :value="option.id"
              />
            </el-select>
          </div>
        </el-form-item>
        <el-form-item label="角色">
          <div class="picker-field">
            <div class="picker-trigger" data-testid="user-form-roles" @click="openRolePicker">
              <template v-if="selectedRoleNames.length > 0">
                <el-tag
                  v-for="roleName in selectedRoleNames"
                  :key="roleName"
                  size="small"
                  type="info"
                  class="picker-tag"
                >
                  {{ roleName }}
                </el-tag>
              </template>
              <span v-else class="picker-placeholder">点击选择角色（可多选，权限取并集）</span>
            </div>
          </div>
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

    <DeptPickerDialog
      v-model="deptDialogVisible"
      title="选择部门（可多选）"
      :tree="deptTree"
      :selected-ids="form.deptIds"
      :multiple="true"
      testid="user-dept-picker"
      @confirm="handleDeptConfirm"
    />
    <RolePickerDialog
      v-model="roleDialogVisible"
      title="选择角色"
      :options="rolePickerOptions"
      :selected-ids="form.roleIds"
      testid="user-role-picker"
      @confirm="handleRoleConfirm"
    />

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

.picker-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
}

.picker-trigger {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  min-height: 32px;
  padding: 3px 8px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-md, 6px);
  background: var(--lc-surface);
  cursor: pointer;
  box-sizing: border-box;
}

.picker-trigger:hover {
  border-color: var(--lc-accent);
}

.picker-tag {
  margin: 0;
}

.picker-placeholder {
  font-size: 13px;
  color: var(--lc-text-muted);
}

.primary-dept-select {
  width: 100%;
}

.dialog-hint {
  margin-left: 84px;
}
</style>
