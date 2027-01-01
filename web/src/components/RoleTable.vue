<script lang="ts">
/** 选角色弹窗中已选角色的最小信息（角色 id + 名称） */
export interface RoleSelection {
  id: number;
  name: string;
}
</script>

<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { ApiError } from '@/api/http';
import { batchDeleteRoles, deleteRole, fetchRoles } from '@/api/roles';
import ListPagination from '@/components/ListPagination.vue';
import ListSelectionBar from '@/components/ListSelectionBar.vue';
import { usePagedList } from '@/composables/usePagedList';
import type { RoleItem } from '@/types/api';

/**
 * 全局角色表格（角色管理页与用户选角色弹窗共用，票 #49）：
 * 列与工具栏与角色管理一致（勾选、角色名称、备注、菜单权限数、按钮权限数、引用用户、操作 编辑/删除；
 * 数据权限列仅角色管理列表（batch）显示，选角色弹窗（pick）不显示）；
 * 操作按钮按当前用户角色管理固定按钮权限显示；新增/编辑由父组件打开编辑器（窗口子标签或弹窗），删除在本组件完成。
 * - mode=batch：角色管理页，勾选用于批量删除（被引用角色禁选），保留批量删除；
 * - mode=pick：选角色弹窗，多选勾选通过 v-model:selected-roles 同步（跨页保留、全部角色可选），隐藏批量删除，
 *   删除已勾选角色时同步取消勾选；被用户引用的角色不可删（服务端拒绝并提示）；
 * - 列排序（ADR-0026）：两种模式共用服务端排序，默认 createdAt 倒序（最新在前）；角色名称/备注可排，
 *   菜单权限数/按钮权限数/引用用户数等派生统计列不显示排序箭头；排序状态不持久化。
 */
interface RoleTableHandle {
  clearSelection?: () => void;
  toggleRowSelection?: (row: RoleItem, selected?: boolean) => void;
}

const props = withDefaults(
  defineProps<{
    /** 是否显示新增角色按钮（角色管理新增固定按钮权限） */
    canAdd?: boolean;
    /** 是否显示编辑按钮（角色管理编辑固定按钮权限） */
    canEdit?: boolean;
    /** 是否显示删除/批量删除（角色管理删除固定按钮权限） */
    canDelete?: boolean;
    /** 是否显示批量删除按钮（管理页 true；选角色弹窗 false） */
    showBatchDelete?: boolean;
    /** 选择模式：batch=管理列表批量删除勾选；pick=选角色多选勾选 */
    mode?: 'batch' | 'pick';
    /** pick 模式已选角色（v-model:selected-roles） */
    selectedRoles?: RoleSelection[];
    /** data-testid 前缀：表格 `${testid}-table`、新增 `${testid}-create-btn` 等 */
    testid?: string;
  }>(),
  {
    canAdd: false,
    canEdit: false,
    canDelete: false,
    showBatchDelete: true,
    mode: 'batch',
    selectedRoles: () => [],
    testid: 'role',
  },
);

const emit = defineEmits<{
  (e: 'update:selectedRoles', roles: RoleSelection[]): void;
  (e: 'create'): void;
  (e: 'edit', role: RoleItem): void;
}>();

const {
  items: roles,
  total,
  page,
  pageSize,
  tablePrefs,
  keywordInput,
  loading,
  loadError,
  setTableRef: setPagedTableRef,
  selectedCount,
  selectedIds,
  load,
  search,
  reset,
  handlePageChange,
  handlePageSizeChange,
  handleSelectionChange: handlePagedSelectionChange,
  clearSelection,
  reloadAfterBatchDelete,
  defaultSort,
  sortOrdersFor,
  handleSortChange,
} = usePagedList<RoleItem>((query) => fetchRoles(query), '角色加载失败，请稍后重试', {
  // 稳定表身份：角色管理列表与选角色弹窗各自独立记忆；列排序默认 createdAt 倒序（ADR-0026）
  tableKey: props.mode === 'pick' ? 'builtin:role-pick' : 'builtin:role-manage',
  sort: true,
});

// ---------- 勾选（batch：批量删除；pick：选角色同步） ----------

const pickTableRef = ref<RoleTableHandle | null>(null);
const pickSelection = ref<RoleSelection[]>([]);
let emittedPickSignature = '';
let syncingPickSelection = false;

function setTableRef(instance: unknown): void {
  setPagedTableRef(instance);
  pickTableRef.value = (instance as RoleTableHandle | null) ?? null;
}

function normalizeSelection(list: RoleSelection[]): RoleSelection[] {
  const map = new Map<number, string>();
  for (const item of list) {
    if (Number.isInteger(item.id) && item.id > 0 && !map.has(item.id)) {
      map.set(item.id, item.name);
    }
  }
  return [...map.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.id - b.id);
}

function selectionSignature(list: RoleSelection[]): string {
  return JSON.stringify(list);
}

function setPickSelection(next: RoleSelection[], notify: boolean): void {
  const normalized = normalizeSelection(next);
  pickSelection.value = normalized;
  if (!notify) {
    return;
  }
  const signature = selectionSignature(normalized);
  if (signature !== emittedPickSignature) {
    emittedPickSignature = signature;
    emit('update:selectedRoles', normalized);
  }
}

/** 将已选角色回填到当前页表格勾选态（并同步服务端最新角色名称） */
async function applyPickSelection(): Promise<void> {
  if (props.mode !== 'pick') {
    return;
  }
  await nextTick();
  const table = pickTableRef.value;
  if (!table) {
    return;
  }
  syncingPickSelection = true;
  try {
    table.clearSelection?.();
    const ids = new Set(pickSelection.value.map((item) => item.id));
    for (const row of roles.value) {
      if (ids.has(row.id)) {
        table.toggleRowSelection?.(row, true);
      }
    }
  } finally {
    syncingPickSelection = false;
  }
  const nameById = new Map(roles.value.map((row) => [row.id, row.name]));
  const refreshed = pickSelection.value.map((item) => {
    const name = nameById.get(item.id);
    return name === undefined || name === item.name ? item : { id: item.id, name };
  });
  if (selectionSignature(refreshed) !== selectionSignature(pickSelection.value)) {
    setPickSelection(refreshed, true);
  }
}

watch(
  () => props.selectedRoles,
  (value) => {
    if (props.mode !== 'pick') {
      return;
    }
    const incoming = normalizeSelection(value ?? []);
    if (selectionSignature(incoming) === selectionSignature(pickSelection.value)) {
      return;
    }
    pickSelection.value = incoming;
    emittedPickSignature = selectionSignature(incoming);
    void applyPickSelection();
  },
  { immediate: true, deep: true },
);

watch(loading, (value) => {
  if (!value && props.mode === 'pick') {
    void applyPickSelection();
  }
});

/** 被用户引用的角色不可删除：管理页禁用勾选；选角色弹窗中仍可选择（仅删除受服务端校验限制） */
function isRoleSelectable(row: RoleItem): boolean {
  return props.mode === 'pick' ? true : row.userCount === 0;
}

function handleTableSelectionChange(rows: RoleItem[]): void {
  if (props.mode === 'pick') {
    if (syncingPickSelection || loading.value) {
      return;
    }
    const currentPageIds = new Set(roles.value.map((row) => row.id));
    const preserved = pickSelection.value.filter((item) => !currentPageIds.has(item.id));
    const selectedOnPage = rows.map((row) => ({ id: row.id, name: row.name }));
    setPickSelection([...preserved, ...selectedOnPage], true);
    return;
  }
  handlePagedSelectionChange(rows);
}

// ---------- 新增 / 编辑 / 删除 ----------

function handleCreate(): void {
  emit('create');
}

function handleEdit(role: RoleItem): void {
  emit('edit', role);
}

async function handleDelete(role: RoleItem): Promise<void> {
  try {
    await ElMessageBox.confirm(`确定删除角色「${role.name}」吗？删除后可在回收站中恢复。`, '删除角色', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    });
  } catch {
    return;
  }
  try {
    await deleteRole(role.id);
    ElMessage.success('角色已删除');
    if (props.mode === 'pick') {
      setPickSelection(
        pickSelection.value.filter((item) => item.id !== role.id),
        true,
      );
    }
    await load();
  } catch (error) {
    // 角色已分配给用户时被拒绝并明确提示
    ElMessage.error(error instanceof ApiError ? error.message : '删除失败，请稍后重试');
  }
}

/** 批量删除选中角色：整批原子，任一被用户引用则整批失败并提示具体原因 */
async function handleBatchDelete(): Promise<void> {
  const ids = [...selectedIds.value];
  if (ids.length === 0) {
    return;
  }
  try {
    await ElMessageBox.confirm(
      `确定删除选中的 ${ids.length} 个角色吗？被用户引用的角色不可删除；删除后可在回收站中恢复。`,
      '批量删除角色',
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
    await batchDeleteRoles(ids);
    ElMessage.success('已删除选中的角色');
    await reloadAfterBatchDelete(ids.length);
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '删除失败，请稍后重试');
  }
}

defineExpose({
  reload: () => load(),
});

onMounted(() => {
  void load();
});
</script>

<template>
  <div class="role-table-wrap">
    <header class="manage-toolbar">
      <div class="manage-toolbar-left">
        <el-input
          v-model="keywordInput"
          class="manage-search"
          placeholder="搜索角色名称/备注"
          clearable
          size="small"
          :data-testid="`${testid}-search-input`"
          @keyup.enter="search"
        />
        <el-button size="small" :data-testid="`${testid}-search-btn`" @click="search">搜索</el-button>
        <el-button size="small" :data-testid="`${testid}-reset-btn`" @click="reset()">重置</el-button>
      </div>
      <div class="manage-toolbar-right">
        <el-button
          v-if="mode === 'batch' && showBatchDelete && canDelete"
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
          新增角色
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
        :data="roles"
        row-key="id"
        :default-sort="defaultSort"
        size="small"
        border
        empty-text="暂无匹配的角色"
        :data-testid="`${testid}-table`"
        @selection-change="handleTableSelectionChange"
        @header-dragend="tablePrefs.handleHeaderDragend"
        @sort-change="handleSortChange"
      >
        <el-table-column
          v-if="mode === 'pick' || canDelete"
          type="selection"
          width="44"
          :selectable="isRoleSelectable"
        />
        <el-table-column
          prop="name"
          column-key="name"
          label="角色名称"
          sortable="custom"
          :sort-orders="sortOrdersFor('name')"
          :width="tablePrefs.columnWidth('name')"
          :min-width="tablePrefs.columnWidth('name') ? undefined : 130"
          show-overflow-tooltip
        >
          <template #default="{ row }">
            <span class="role-name">{{ row.name }}</span>
          </template>
        </el-table-column>
        <el-table-column
          prop="remark"
          column-key="remark"
          label="备注"
          sortable="custom"
          :sort-orders="sortOrdersFor('remark')"
          :width="tablePrefs.columnWidth('remark')"
          :min-width="tablePrefs.columnWidth('remark') ? undefined : 150"
          show-overflow-tooltip
        >
          <template #default="{ row }">
            <span v-if="row.remark">{{ row.remark }}</span>
            <span v-else class="role-empty-cell">—</span>
          </template>
        </el-table-column>
        <el-table-column
          v-if="mode === 'batch'"
          column-key="dataPermission"
          label="数据权限"
          :width="tablePrefs.columnWidth('dataPermission') ?? 108"
          align="center"
        >
          <template v-slot="{ row }">
            <el-tag size="small" :type="row.dataPermission ? 'warning' : 'info'" :data-testid="`${testid}-dp-tag`">
              {{ row.dataPermission ? '已开启' : '未开启' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column
          column-key="menus"
          label="菜单权限"
          :width="tablePrefs.columnWidth('menus') ?? 100"
          align="center"
        >
          <template #default="{ row }">
            <span :data-testid="`${testid}-menu-count`">{{ row.menuIds.length }} 个菜单</span>
          </template>
        </el-table-column>
        <el-table-column
          column-key="buttons"
          label="按钮权限"
          :width="tablePrefs.columnWidth('buttons') ?? 100"
          align="center"
        >
          <template #default="{ row }">
            <span :data-testid="`${testid}-button-count`">{{ row.buttonConfigIds.length }} 个按钮</span>
          </template>
        </el-table-column>
        <el-table-column
          column-key="users"
          label="引用用户"
          :width="tablePrefs.columnWidth('users') ?? 84"
          align="center"
        >
          <template #default="{ row }">
            <span
              :data-testid="`${testid}-user-count`"
              :title="row.userCount > 0 ? '角色已分配给用户，不可删除，不可勾选批量删除' : undefined"
              >{{ row.userCount }}</span
            >
          </template>
        </el-table-column>
        <el-table-column v-if="canEdit || canDelete" label="操作" width="140" align="center" fixed="right">
          <template #default="{ row }">
            <div class="row-actions">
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
                v-if="canDelete"
                size="small"
                link
                type="danger"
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
          v-if="mode === 'batch' && canDelete"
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
.role-table-wrap {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.manage-search {
  width: 240px;
}

.role-name {
  font-weight: 600;
  color: var(--lc-text);
}

.role-empty-cell {
  color: var(--lc-text-faint);
}
</style>
