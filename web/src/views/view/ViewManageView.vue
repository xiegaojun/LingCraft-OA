<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { batchDeleteViews, deleteView, fetchViewOptions, fetchViews } from '@/api/views';
import { ApiError } from '@/api/http';
import ListPagination from '@/components/ListPagination.vue';
import ListSelectionBar from '@/components/ListSelectionBar.vue';
import { usePagedList } from '@/composables/usePagedList';
import { useColumnSort } from '@/composables/useColumnSort';
import { useAuthStore } from '@/stores/auth';
import { useDesktopStore } from '@/stores/desktop';
import type { MenuItem, ViewFormOption, ViewItem } from '@/types/api';
import { estimateRowActionsWidth } from './view-format';

/** 视图设计列表页：在「视图设计」内置菜单的窗口中渲染（table：搜索/数据源筛选/分页/勾选批量删除/新增/编辑/删除） */
const props = defineProps<{
  menu: MenuItem;
}>();

const desktop = useDesktopStore();
const auth = useAuthStore();

const canAdd = computed(() => auth.hasMenuButton(props.menu.id, 'add'));
const canEdit = computed(() => auth.hasMenuButton(props.menu.id, 'edit'));
const canDelete = computed(() => auth.hasMenuButton(props.menu.id, 'delete'));
const rowActionsWidth = computed(() =>
  estimateRowActionsWidth([
    ...(canEdit.value ? [{ label: '编辑' }] : []),
    ...(canDelete.value ? [{ label: '删除' }] : []),
  ]),
);
/** 数据源（目标表单）筛选：'' 表示全部 */
const filterFormId = ref<number | ''>('');
const formOptions = ref<ViewFormOption[]>([]);

const {
  items: views,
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
} = usePagedList<ViewItem>(
  (query) => {
    const params = { ...query, ...sortQuery.value };
    return fetchViews(filterFormId.value === '' ? params : { ...params, formId: filterFormId.value });
  },
  '视图加载失败，请稍后重试',
  { tableKey: 'builtin:view-design' },
);

/** 列排序状态（ADR-0026）：默认 createdAt 倒序，点击列头 asc → desc → 取消回默认；不持久化 */
const { sortQuery, defaultSort, sortOrdersFor, handleSortChange } = useColumnSort({
  onChange: () => {
    page.value = 1;
    void load();
  },
});

async function loadOptions(): Promise<void> {
  try {
    formOptions.value = await fetchViewOptions();
  } catch {
    // 数据源下拉候选项加载失败不阻断视图列表展示
  }
}

async function reloadAll(): Promise<void> {
  await Promise.all([load(), loadOptions()]);
}

let unsubscribeSaved: (() => void) | null = null;

onMounted(() => {
  unsubscribeSaved = desktop.onTabSaved(props.menu.id, (detail) => {
    if (detail.kind === 'view-designer') {
      void load();
    }
  });
  void reloadAll();
});

onUnmounted(() => {
  unsubscribeSaved?.();
});

/** 数据源筛选变化：回到第 1 页并重新加载（保留已应用的搜索关键字） */
function handleFilterChange(): void {
  page.value = 1;
  clearSelection();
  void load();
}

/** 重置：清空关键字与数据源筛选并回到第 1 页 */
function handleReset(): void {
  reset(() => {
    filterFormId.value = '';
  });
}

function openCreate(): void {
  desktop.openDesignerTab(props.menu.id, 'view-designer');
}

function openEdit(view: ViewItem): void {
  desktop.openDesignerTab(props.menu.id, 'view-designer', {
    targetId: view.id,
    name: view.name,
    data: view,
  });
}

async function handleDelete(view: ViewItem): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `确定删除视图「${view.name}」吗？删除后可在回收站中恢复；仅软删视图定义，不会影响数据源表单及其数据。`,
      '删除视图',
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
    await deleteView(view.id);
    ElMessage.success('视图已删除');
    await load();
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '删除失败，请稍后重试');
  }
}

/** 批量删除选中视图：整批原子软删（任一不存在则整批失败并提示具体原因） */
async function handleBatchDelete(): Promise<void> {
  const ids = [...selectedIds.value];
  if (ids.length === 0) {
    return;
  }
  try {
    await ElMessageBox.confirm(
      `确定删除选中的 ${ids.length} 个视图吗？删除后可在回收站中恢复；仅软删视图定义，不会影响数据源表单及其数据。`,
      '批量删除视图',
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
    await batchDeleteViews(ids);
    ElMessage.success('已删除选中的视图');
    await reloadAfterBatchDelete(ids.length);
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '删除失败，请稍后重试');
  }
}

function visibleColumnCount(view: ViewItem): number {
  return view.columns.filter((column) => column.visible).length;
}

function sourceLabel(view: ViewItem): string {
  if (view.sourceType === 'api') {
    return '自定义 API';
  }
  const formLabel = view.formName || `#${view.formId}`;
  if (view.sourceType === 'join') {
    return `组合：${formLabel}`;
  }
  return formLabel;
}
</script>

<template>
  <div class="view-manage-page" data-testid="view-manage-page">
    <header class="manage-toolbar">
      <div class="manage-toolbar-left">
        <el-input
          v-model="keywordInput"
          class="manage-search"
          placeholder="搜索视图名称"
          clearable
          size="small"
          data-testid="view-search-input"
          @keyup.enter="search"
        />
        <span class="manage-filter-label">数据源</span>
        <el-select
          v-model="filterFormId"
          class="manage-filter"
          size="small"
          placeholder="全部数据源"
          clearable
          data-testid="view-filter-source"
          @change="handleFilterChange"
        >
          <el-option label="全部数据源" :value="''" />
          <el-option v-for="form in formOptions" :key="form.id" :label="form.name" :value="form.id" />
        </el-select>
        <el-button size="small" data-testid="view-search-btn" @click="search">搜索</el-button>
        <el-button size="small" data-testid="view-reset-btn" @click="handleReset">重置</el-button>
      </div>
      <div class="manage-toolbar-right">
        <el-button
          v-if="canDelete"
          type="danger"
          size="small"
          :disabled="selectedCount === 0"
          data-testid="view-batch-delete-btn"
          @click="handleBatchDelete"
        >
          批量删除
        </el-button>
        <el-button v-if="canAdd" type="primary" size="small" data-testid="view-create-btn" @click="openCreate">
          新增视图
        </el-button>
      </div>
    </header>

    <div v-if="loadError" class="manage-error" data-testid="view-load-error">
      <span>{{ loadError }}</span>
      <el-button size="small" type="primary" @click="reloadAll">重新加载</el-button>
    </div>

    <template v-else>
      <el-table
        :ref="setTableRef"
        v-loading="loading"
        :data="views"
        :default-sort="defaultSort"
        row-key="id"
        size="small"
        border
        empty-text="暂无视图，点击「新增视图」创建"
        data-testid="view-table"
        @selection-change="handleSelectionChange"
        @header-dragend="tablePrefs.handleHeaderDragend"
        @sort-change="handleSortChange"
      >
        <el-table-column v-if="canDelete" type="selection" width="44" />
        <el-table-column
          prop="id"
          column-key="id"
          label="ID"
          sortable="custom"
          :sort-orders="sortOrdersFor('id')"
          :width="tablePrefs.columnWidth('id') ?? 64"
          align="center"
        />
        <el-table-column
          prop="name"
          column-key="name"
          label="视图名称"
          sortable="custom"
          :sort-orders="sortOrdersFor('name')"
          :width="tablePrefs.columnWidth('name')"
          :min-width="tablePrefs.columnWidth('name') ? undefined : 140"
          show-overflow-tooltip
        />
        <el-table-column
          column-key="source"
          label="数据源"
          :width="tablePrefs.columnWidth('source')"
          :min-width="tablePrefs.columnWidth('source') ? undefined : 140"
          show-overflow-tooltip
        >
          <template #default="{ row }">
            <span>{{ sourceLabel(row) }}</span>
          </template>
        </el-table-column>
        <el-table-column
          column-key="columnCount"
          label="显示列数"
          :width="tablePrefs.columnWidth('columnCount') ?? 90"
          align="center"
        >
          <template #default="{ row }">{{ visibleColumnCount(row) }}</template>
        </el-table-column>
        <el-table-column
          column-key="searchCount"
          label="搜索项"
          :width="tablePrefs.columnWidth('searchCount') ?? 80"
          align="center"
        >
          <template #default="{ row }">{{ row.searchItems.length }}</template>
        </el-table-column>
        <el-table-column
          prop="pageSize"
          column-key="pageSize"
          label="分页大小"
          sortable="custom"
          :sort-orders="sortOrdersFor('pageSize')"
          :width="tablePrefs.columnWidth('pageSize') ?? 90"
          align="center"
        >
          <template #default="{ row }">{{ row.pageSize }}</template>
        </el-table-column>
        <el-table-column
          prop="updatedAt"
          column-key="updatedAt"
          label="更新时间"
          sortable="custom"
          :sort-orders="sortOrdersFor('updatedAt')"
          :width="tablePrefs.columnWidth('updatedAt') ?? 158"
          show-overflow-tooltip
        />
        <el-table-column v-if="canEdit || canDelete" label="操作" :width="rowActionsWidth" align="center" fixed="right">
          <template #default="{ row }">
            <div class="row-actions">
              <el-button
                v-if="canEdit"
                size="small"
                link
                type="primary"
                data-testid="view-edit-btn"
                @click="openEdit(row)"
              >
                编辑
              </el-button>
              <el-button
                v-if="canDelete"
                size="small"
                link
                type="danger"
                data-testid="view-delete-btn"
                @click="handleDelete(row)"
              >
                删除
              </el-button>
            </div>
          </template>
        </el-table-column>
      </el-table>

      <footer class="list-footer">
        <ListSelectionBar v-if="canDelete" :count="selectedCount" testid="view" @clear="clearSelection" />
        <ListPagination
          :page="page"
          :page-size="pageSize"
          :total="total"
          testid="view"
          @page-change="handlePageChange"
          @size-change="handlePageSizeChange"
        />
      </footer>
    </template>
  </div>
</template>

<style scoped>
.manage-search {
  width: 200px;
}

.manage-filter-label {
  font-size: 13px;
  color: var(--lc-text-3);
}

.manage-filter {
  width: 170px;
}

.view-manage-page .row-actions {
  gap: 8px;
  flex-wrap: nowrap;
  white-space: nowrap;
}

.view-manage-page .row-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}
</style>
