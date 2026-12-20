<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { ApiError } from '@/api/http';
import { batchDeleteRoles, deleteRole, fetchRoles } from '@/api/roles';
import ListPagination from '@/components/ListPagination.vue';
import ListSelectionBar from '@/components/ListSelectionBar.vue';
import { usePagedList } from '@/composables/usePagedList';
import { useAuthStore } from '@/stores/auth';
import { useDesktopStore } from '@/stores/desktop';
import type { MenuItem, RoleItem } from '@/types/api';

/**
 * 角色管理列表页：在「角色管理」内置菜单的窗口中渲染；
 * 新增/编辑在当前窗口打开角色编辑子标签（完整权限树），保存成功后子标签自动关闭并刷新角色列表；
 * 操作按钮按角色管理固定按钮权限显隐。
 */
const props = defineProps<{
  menu: MenuItem;
}>();

const desktop = useDesktopStore();
const auth = useAuthStore();

const canAdd = computed(() => auth.hasMenuButton(props.menu.id, 'add'));
const canEdit = computed(() => auth.hasMenuButton(props.menu.id, 'edit'));
const canDelete = computed(() => auth.hasMenuButton(props.menu.id, 'delete'));

const {
  items: roles,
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
} = usePagedList<RoleItem>((query) => fetchRoles(query), '角色加载失败，请稍后重试');

let unsubscribeSaved: (() => void) | null = null;

onMounted(() => {
  unsubscribeSaved = desktop.onTabSaved(props.menu.id, (detail) => {
    if (detail.kind === 'role-editor') {
      void load();
    }
  });
  void load();
});

onUnmounted(() => {
  unsubscribeSaved?.();
});

/** 被用户引用的角色不可删除，禁用勾选 */
function isRoleSelectable(row: RoleItem): boolean {
  return row.userCount === 0;
}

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

// ---------- 删除 ----------

async function handleDelete(role: RoleItem): Promise<void> {
  try {
    await ElMessageBox.confirm(`确定删除角色「${role.name}」吗？`, '删除角色', {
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
    await ElMessageBox.confirm(`确定删除选中的 ${ids.length} 个角色吗？被用户引用的角色不可删除。`, '批量删除角色', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    });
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
</script>

<template>
  <div class="manage-page" data-testid="role-manage-page">
    <header class="manage-toolbar">
      <div class="manage-toolbar-left">
        <el-input
          v-model="keywordInput"
          class="manage-search"
          placeholder="搜索角色名称/备注"
          clearable
          size="small"
          data-testid="role-search-input"
          @keyup.enter="search"
        />
        <el-button size="small" data-testid="role-search-btn" @click="search">搜索</el-button>
        <el-button size="small" data-testid="role-reset-btn" @click="reset()">重置</el-button>
      </div>
      <div class="manage-toolbar-right">
        <el-button
          v-if="canDelete"
          type="danger"
          size="small"
          :disabled="selectedCount === 0"
          data-testid="role-batch-delete-btn"
          @click="handleBatchDelete"
        >
          批量删除
        </el-button>
        <el-button v-if="canAdd" type="primary" size="small" data-testid="role-create-btn" @click="openCreate">
          新增角色
        </el-button>
      </div>
    </header>

    <div v-if="loadError" class="manage-error" data-testid="role-load-error">
      <span>{{ loadError }}</span>
      <el-button size="small" type="primary" @click="load">重新加载</el-button>
    </div>

    <template v-else>
      <el-table
        :ref="setTableRef"
        v-loading="loading"
        :data="roles"
        row-key="id"
        size="small"
        border
        empty-text="暂无匹配的角色"
        data-testid="role-table"
        @selection-change="handleSelectionChange"
      >
        <el-table-column v-if="canDelete" type="selection" width="44" :selectable="isRoleSelectable" />
        <el-table-column label="角色名称" min-width="130" show-overflow-tooltip>
          <template #default="{ row }">
            <span class="role-name">{{ row.name }}</span>
          </template>
        </el-table-column>
        <el-table-column label="备注" min-width="150" show-overflow-tooltip>
          <template #default="{ row }">
            <span v-if="row.remark">{{ row.remark }}</span>
            <span v-else class="role-empty-cell">—</span>
          </template>
        </el-table-column>
        <el-table-column label="菜单权限" width="100" align="center">
          <template #default="{ row }">
            <span data-testid="role-menu-count">{{ row.menuIds.length }} 个菜单</span>
          </template>
        </el-table-column>
        <el-table-column label="按钮权限" width="100" align="center">
          <template #default="{ row }">
            <span data-testid="role-button-count">{{ row.buttonConfigIds.length }} 个按钮</span>
          </template>
        </el-table-column>
        <el-table-column label="引用用户" width="84" align="center">
          <template #default="{ row }">
            <span
              data-testid="role-user-count"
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
                data-testid="role-edit-btn"
                @click="openEdit(row)"
              >
                编辑
              </el-button>
              <el-button
                v-if="canDelete"
                size="small"
                link
                type="danger"
                data-testid="role-delete-btn"
                @click="handleDelete(row)"
              >
                删除
              </el-button>
            </div>
          </template>
        </el-table-column>
      </el-table>

      <footer class="list-footer">
        <ListSelectionBar v-if="canDelete" :count="selectedCount" testid="role" @clear="clearSelection" />
        <ListPagination
          :page="page"
          :page-size="pageSize"
          :total="total"
          testid="role"
          @page-change="handlePageChange"
          @size-change="handlePageSizeChange"
        />
      </footer>
    </template>
  </div>
</template>

<style scoped>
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
