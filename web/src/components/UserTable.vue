<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { removeDeptMembers } from '@/api/depts';
import { ApiError } from '@/api/http';
import { batchDeleteUsers, deleteUser, fetchUsers } from '@/api/users';
import ListPagination from '@/components/ListPagination.vue';
import ListSelectionBar from '@/components/ListSelectionBar.vue';
import { usePagedList } from '@/composables/usePagedList';
import type { DataPermissionSource, UserItem } from '@/types/api';

/**
 * 全局用户表格（用户管理页与组织架构部门用户弹窗共用）：
 * - mode=manage：用户管理页，支持批量删除与完整行操作（编辑/启用停用/重置密码/删除），按用户管理固定按钮权限显隐；
 * - mode=dept：组织架构部门成员列表，按部门过滤用户（含兼任），顶部按钮为「添加用户」（emit create 由父弹窗打开成员选择器），
 *   行操作仅保留「移除」（仅解除部门成员关系、绝不删除账号，emit deleted 通知父弹窗轻量刷新部门计数），隐藏勾选与批量删除；
 *   dept 模式下 canAdd / canDelete 分别由部门成员管理权限（org:user）驱动；
 * - 列排序（ADR-0026）：两种模式共用服务端排序，默认 createdAt 倒序（最新在前）；姓名/账号/手机/身份证号/状态可排，
 *   部门/角色/是否在线等派生展示列不显示排序箭头；排序状态不持久化。
 */
const props = withDefaults(
  defineProps<{
    /** data-testid 前缀：表格 `${testid}-table`、新增 `${testid}-create-btn`（dept 模式为 `${testid}-add-btn`）等 */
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
  tablePrefs,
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
  defaultSort,
  sortOrdersFor,
  handleSortChange,
} = usePagedList<UserItem>(
  (query, signal) =>
    fetchUsers(
      {
        ...query,
        deptId: props.mode === 'dept' ? (props.deptId ?? undefined) : undefined,
      },
      signal,
    ),
  '用户加载失败，请稍后重试',
  // 稳定表身份：用户管理页与组织架构部门成员弹窗各自独立记忆列宽/pageSize；列排序默认 createdAt 倒序（ADR-0026）
  { tableKey: props.mode === 'dept' ? 'builtin:org-dept-users' : 'builtin:user-manage', sort: true },
);

const removingMember = ref(false);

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

/** 数据权限来源小字：受限时按来源类型去重拼接（自身/角色/部门），admin 显示超管豁免，不受限不显示 */
function dataPermissionSummary(row: UserItem): string {
  if (row.isSuperAdmin) {
    return '超管豁免';
  }
  if (!row.dataPermissionRestricted) {
    return '';
  }
  const labels: Record<DataPermissionSource['type'], string> = { self: '自身', role: '角色', dept: '部门' };
  const result: string[] = [];
  for (const source of row.dataPermissionSources ?? []) {
    const label = labels[source.type];
    if (source.enabled && label && !result.includes(label)) {
      result.push(label);
    }
  }
  return result.join('、');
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
  if (props.mode !== 'manage' || user.isSuperAdmin) {
    return;
  }
  try {
    await ElMessageBox.confirm(
      `确定删除用户「${user.name}（${user.username}）」吗？删除后可在回收站中恢复。`,
      '删除用户',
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
    await deleteUser(user.id);
    ElMessage.success('用户已删除');
    emit('deleted', user);
    await load();
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '删除失败，请稍后重试');
  }
}

/** 部门成员模式「移除」：仅解除当前部门关系，绝不删除用户账号 */
async function handleRemoveMember(user: UserItem): Promise<void> {
  if (props.mode !== 'dept' || props.deptId === null || removingMember.value) {
    return;
  }
  try {
    await ElMessageBox.confirm(`将「${user.name}」移出当前部门？仅解除部门所属关系，不会删除用户账号`, '移除部门成员', {
      type: 'warning',
      confirmButtonText: '移除',
      cancelButtonText: '取消',
    });
  } catch {
    return;
  }
  removingMember.value = true;
  try {
    await removeDeptMembers(props.deptId, [user.id]);
    ElMessage.success('已移出当前部门');
    emit('deleted', user);
    if (users.value.length <= 1 && page.value > 1) {
      handlePageChange(page.value - 1);
    } else {
      await load();
    }
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '移出部门失败，请稍后重试');
  } finally {
    removingMember.value = false;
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
      `确定删除选中的 ${ids.length} 个用户吗？删除后可在回收站中恢复（角色、部门与负责人关联保留）。`,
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
          v-if="mode === 'manage' && canAdd"
          type="primary"
          size="small"
          :data-testid="`${testid}-create-btn`"
          @click="handleCreate"
        >
          新增用户
        </el-button>
        <el-button
          v-if="mode === 'dept' && canAdd"
          type="primary"
          size="small"
          :data-testid="`${testid}-add-btn`"
          @click="handleCreate"
        >
          添加用户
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
        :default-sort="defaultSort"
        size="small"
        border
        empty-text="暂无匹配的用户"
        :data-testid="`${testid}-table`"
        @selection-change="handleSelectionChange"
        @header-dragend="tablePrefs.handleHeaderDragend"
        @sort-change="handleSortChange"
      >
        <el-table-column
          v-if="mode === 'manage' && canDelete"
          type="selection"
          width="44"
          :selectable="isUserSelectable"
        />
        <el-table-column
          prop="name"
          column-key="name"
          label="姓名"
          sortable="custom"
          :sort-orders="sortOrdersFor('name')"
          :width="tablePrefs.columnWidth('name')"
          :min-width="tablePrefs.columnWidth('name') ? undefined : 96"
          show-overflow-tooltip
        />
        <el-table-column
          prop="username"
          column-key="username"
          label="账号"
          sortable="custom"
          :sort-orders="sortOrdersFor('username')"
          :width="tablePrefs.columnWidth('username')"
          :min-width="tablePrefs.columnWidth('username') ? undefined : 112"
          show-overflow-tooltip
        >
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
        <el-table-column
          column-key="depts"
          label="部门"
          :width="tablePrefs.columnWidth('depts')"
          :min-width="tablePrefs.columnWidth('depts') ? undefined : 130"
          show-overflow-tooltip
        >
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
        <el-table-column
          column-key="roles"
          label="角色"
          :width="tablePrefs.columnWidth('roles')"
          :min-width="tablePrefs.columnWidth('roles') ? undefined : 120"
          show-overflow-tooltip
        >
          <template #default="{ row }">
            <span v-if="row.roleNames.length" class="user-roles-cell" :data-testid="`${testid}-roles-cell`">
              <el-tag v-for="roleName in row.roleNames" :key="roleName" size="small" type="info" class="user-role-tag">
                {{ roleName }}
              </el-tag>
            </span>
            <span v-else class="user-empty-cell">—</span>
          </template>
        </el-table-column>
        <el-table-column
          v-if="mode === 'manage'"
          column-key="dataPermission"
          label="数据权限"
          :width="tablePrefs.columnWidth('dataPermission') ?? 110"
        >
          <template v-slot="{ row }">
            <div class="user-perm-cell" :data-testid="`${testid}-data-permission-cell`">
              <el-tag
                size="small"
                :type="row.dataPermissionRestricted ? 'warning' : 'info'"
                class="user-perm-tag"
                :data-testid="`${testid}-data-permission-tag`"
              >
                {{ row.dataPermissionRestricted ? '仅本人' : '全部' }}
              </el-tag>
              <span
                v-if="dataPermissionSummary(row)"
                class="user-perm-src"
                :data-testid="`${testid}-data-permission-src`"
                :title="dataPermissionSummary(row)"
              >
                {{ dataPermissionSummary(row) }}
              </span>
            </div>
          </template>
        </el-table-column>
        <el-table-column
          prop="phone"
          column-key="phone"
          label="手机"
          sortable="custom"
          :sort-orders="sortOrdersFor('phone')"
          :width="tablePrefs.columnWidth('phone')"
          :min-width="tablePrefs.columnWidth('phone') ? undefined : 112"
          show-overflow-tooltip
        >
          <template #default="{ row }">
            <span v-if="row.phone">{{ row.phone }}</span>
            <span v-else class="user-empty-cell">—</span>
          </template>
        </el-table-column>
        <el-table-column
          prop="idCard"
          column-key="idCard"
          label="身份证号"
          sortable="custom"
          :sort-orders="sortOrdersFor('idCard')"
          :width="tablePrefs.columnWidth('idCard')"
          :min-width="tablePrefs.columnWidth('idCard') ? undefined : 160"
          show-overflow-tooltip
        >
          <template #default="{ row }">
            <span v-if="row.idCard" :data-testid="`${testid}-idcard-cell`">{{ row.idCard }}</span>
            <span v-else class="user-empty-cell">—</span>
          </template>
        </el-table-column>
        <el-table-column
          prop="status"
          column-key="status"
          label="状态"
          sortable="custom"
          :sort-orders="sortOrdersFor('status')"
          :width="tablePrefs.columnWidth('status') ?? 76"
          align="center"
        >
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
        <el-table-column
          column-key="online"
          label="是否在线"
          :width="tablePrefs.columnWidth('online') ?? 90"
          align="center"
        >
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
                v-if="mode === 'manage' && canDelete"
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
              <el-button
                v-if="mode === 'dept' && canDelete"
                size="small"
                link
                type="danger"
                :data-testid="`${testid}-remove-btn`"
                @click="handleRemoveMember(row)"
              >
                移除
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

.user-perm-cell {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  line-height: 1.2;
}

.user-perm-tag {
  margin: 0;
}

.user-perm-src {
  font-size: 10.5px;
  color: var(--lc-text-3);
  white-space: nowrap;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
