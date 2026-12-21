<script setup lang="ts">
import { onMounted, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { ApiError } from '@/api/http';
import { batchDeleteUsers, deleteUser, fetchUsers } from '@/api/users';
import ListPagination from '@/components/ListPagination.vue';
import ListSelectionBar from '@/components/ListSelectionBar.vue';
import { usePagedList } from '@/composables/usePagedList';
import type { UserItem } from '@/types/api';

/**
 * 全局用户表格（用户管理页与组织架构部门用户弹窗共用，票 #49）：
 * 列与用户管理一致（勾选、姓名、账号、部门、角色、手机、身份证号、状态、是否在线、操作）。
 * - mode=manage：用户管理页，支持批量删除与完整行操作（编辑/启用停用/重置密码/删除），按用户管理固定按钮权限显隐；
 * - mode=dept：组织架构部门用户弹窗，按部门过滤用户（主部门或任一所属部门为该部门，含兼任部门），
 *   行操作仅保留「删除」（按用户管理删除权限控制显隐，服务端校验），隐藏批量删除与勾选；
 *   操作后通过 deleted 事件通知父组件刷新部门用户数。
 */
const props = withDefaults(
  defineProps<{
    /** data-testid 前缀：表格 `${testid}-table`、新增 `${testid}-create-btn` 等 */
    testid?: string;
    /** manage=用户管理页；dept=组织架构部门用户弹窗 */
    mode?: 'manage' | 'dept';
    /** dept 模式按部门过滤（主部门或任一所属部门） */
    deptId?: number | null;
    canAdd?: boolean;
    canEdit?: boolean;
    canToggleStatus?: boolean;
    canResetPassword?: boolean;
    canDelete?: boolean;
  }>(),
  {
    testid: 'user',
    mode: 'manage',
    deptId: null,
    canAdd: false,
    canEdit: false,
    canToggleStatus: false,
    canResetPassword: false,
    canDelete: false,
  },
);

const emit = defineEmits<{
  (e: 'create'): void;
  (e: 'edit', user: UserItem): void;
  (e: 'toggle-status', user: UserItem): void;
  (e: 'reset-password', user: UserItem): void;
  (e: 'deleted', user: UserItem): void;
}>();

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
} = usePagedList<UserItem>(
  (query) =>
    fetchUsers({
      ...query,
      deptId: props.mode === 'dept' ? (props.deptId ?? undefined) : undefined,
    }),
  '用户加载失败，请稍后重试',
);

onMounted(() => {
  void load();
});

watch(
  () => props.deptId,
  () => {
    if (props.mode === 'dept') {
      reset();
    }
  },
);

/** 内置超管 admin 不可删除，禁用勾选 */
function isUserSelectable(row: UserItem): boolean {
  return !row.isSuperAdmin;
}

function handleCreate(): void {
  emit('create');
}

function handleEdit(user: UserItem): void {
  emit('edit', user);
}

function handleToggleStatus(user: UserItem): void {
  emit('toggle-status', user);
}

function handleResetPassword(user: UserItem): void {
  emit('reset-password', user);
}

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
    emit('deleted', user);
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

defineExpose({
  reload: () => load(),
});
</script>

<template>
  <div class="user-table-wrap">
    <header class="manage-toolbar">
      <div class="manage-toolbar-left">
        <el-input
          v-model="keywordInput"
          class="manage-search"
          placeholder="搜索账号/姓名/手机/邮箱/部门"
          clearable
          size="small"
          autocomplete="off"
          :data-testid="`${testid}-search-input`"
          @keyup.enter="search"
        />
        <el-button size="small" :data-testid="`${testid}-search-btn`" @click="search">搜索</el-button>
        <el-button size="small" :data-testid="`${testid}-reset-btn`" @click="reset()">重置</el-button>
      </div>
      <div class="manage-toolbar-right">
        <el-button
          v-if="mode === 'manage' && canDelete"
          type="danger"
          size="small"
          :disabled="selectedCount === 0"
          :data-testid="`${testid}-batch-delete-btn`"
          @click="handleBatchDelete"
        >
          批量删除
        </el-button>
        <el-button
          v-if="canAdd"
          type="primary"
          size="small"
          :data-testid="`${testid}-create-btn`"
          @click="handleCreate"
        >
          新增用户
        </el-button>
      </div>
    </header>

    <div v-if="loadError" class="manage-error" :data-testid="`${testid}-load-error`">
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
        :data-testid="`${testid}-table`"
        @selection-change="handleSelectionChange"
      >
        <el-table-column
          v-if="mode === 'manage' && canDelete"
          type="selection"
          width="44"
          :selectable="isUserSelectable"
        />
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
            <span v-if="row.deptNames.length" class="user-depts-cell" :data-testid="`${testid}-depts-cell`">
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
            <span v-if="row.roleNames.length" class="user-roles-cell" :data-testid="`${testid}-roles-cell`">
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
            <span v-if="row.idCard" :data-testid="`${testid}-idcard-cell`">{{ row.idCard }}</span>
            <span v-else class="user-empty-cell">—</span>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="76" align="center">
          <template #default="{ row }">
            <el-tag
              size="small"
              :type="row.status === 'enabled' ? 'success' : 'danger'"
              :data-testid="`${testid}-status-tag`"
            >
              {{ row.status === 'enabled' ? '启用' : '停用' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="是否在线" width="90" align="center">
          <template #default="{ row }">
            <el-tag size="small" :type="row.online ? 'success' : 'info'" :data-testid="`${testid}-online-tag`">
              {{ row.online ? '在线' : '离线' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column
          v-if="mode === 'dept' ? canDelete : canEdit || canToggleStatus || canResetPassword || canDelete"
          label="操作"
          :width="mode === 'dept' ? 80 : 220"
          align="center"
          fixed="right"
        >
          <template #default="{ row }">
            <div class="row-actions">
              <template v-if="mode === 'manage'">
                <el-button
                  v-if="canEdit"
                  size="small"
                  link
                  type="primary"
                  :data-testid="`${testid}-edit-btn`"
                  @click="handleEdit(row)"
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
                  :data-testid="`${testid}-toggle-btn`"
                  @click="handleToggleStatus(row)"
                >
                  {{ row.status === 'enabled' ? '停用' : '启用' }}
                </el-button>
                <el-button
                  v-if="canResetPassword"
                  size="small"
                  link
                  type="primary"
                  :data-testid="`${testid}-reset-pwd-btn`"
                  @click="handleResetPassword(row)"
                >
                  重置密码
                </el-button>
              </template>
              <el-button
                v-if="canDelete"
                size="small"
                link
                type="danger"
                :disabled="row.isSuperAdmin"
                :title="row.isSuperAdmin ? '内置超管不可删除' : undefined"
                :data-testid="`${testid}-delete-btn`"
                @click="handleDelete(row)"
              >
                删除
              </el-button>
            </div>
          </template>
        </el-table-column>
      </el-table>

      <footer class="list-footer">
        <ListSelectionBar
          v-if="mode === 'manage' && canDelete"
          :count="selectedCount"
          :testid="testid"
          @clear="clearSelection"
        />
        <ListPagination
          :page="page"
          :page-size="pageSize"
          :total="total"
          :testid="testid"
          @page-change="handlePageChange"
          @size-change="handlePageSizeChange"
        />
      </footer>
    </template>
  </div>
</template>

<style scoped>
.user-table-wrap {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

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
