<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { batchDeleteDashboards, deleteDashboard, fetchDashboards } from '@/api/dashboards';
import { ApiError } from '@/api/http';
import ListPagination from '@/components/ListPagination.vue';
import ListSelectionBar from '@/components/ListSelectionBar.vue';
import { usePagedList } from '@/composables/usePagedList';
import { useColumnSort } from '@/composables/useColumnSort';
import { useAuthStore } from '@/stores/auth';
import { useDesktopStore } from '@/stores/desktop';
import type { DashboardChart, DashboardItem, MenuItem } from '@/types/api';

/** 看板设计列表页：在「看板设计」内置菜单的窗口中渲染（table：搜索/重置/分页/勾选批量删除/新增/编辑/删除） */
const props = defineProps<{
  menu: MenuItem;
}>();

const desktop = useDesktopStore();
const auth = useAuthStore();

const canAdd = computed(() => auth.hasMenuButton(props.menu.id, 'add'));
const canEdit = computed(() => auth.hasMenuButton(props.menu.id, 'edit'));
const canDelete = computed(() => auth.hasMenuButton(props.menu.id, 'delete'));

const {
  items: dashboards,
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
} = usePagedList<DashboardItem>(
  (query) => fetchDashboards({ ...query, ...sortQuery.value }),
  '看板加载失败，请稍后重试',
  {
    tableKey: 'builtin:dashboard-design',
  },
);

/** 列排序状态（ADR-0026）：默认 createdAt 倒序，点击列头 asc → desc → 取消回默认；不持久化 */
const { sortQuery, defaultSort, sortOrdersFor, handleSortChange } = useColumnSort({
  onChange: () => {
    page.value = 1;
    void load();
  },
});

let unsubscribeSaved: (() => void) | null = null;

onMounted(() => {
  unsubscribeSaved = desktop.onTabSaved(props.menu.id, (detail) => {
    if (detail.kind === 'dashboard-designer') {
      void load();
    }
  });
  void load();
});

onUnmounted(() => {
  unsubscribeSaved?.();
});

function openCreate(): void {
  desktop.openDesignerTab(props.menu.id, 'dashboard-designer', { maximize: true });
}

function openEdit(dashboard: DashboardItem): void {
  desktop.openDesignerTab(props.menu.id, 'dashboard-designer', {
    targetId: dashboard.id,
    name: dashboard.name,
    data: dashboard,
    maximize: true,
  });
}

function chartSummary(charts: DashboardChart[]): string {
  return charts.map((chart) => chart.title || chart.type).join('、') || '—';
}

async function handleDelete(dashboard: DashboardItem): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `确定删除看板「${dashboard.name}」吗？删除后可在回收站中恢复；仅软删看板定义，不会影响数据源表单及其数据。`,
      '删除看板',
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
    await deleteDashboard(dashboard.id);
    ElMessage.success('看板已删除');
    await load();
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '删除失败，请稍后重试');
  }
}

/** 批量删除选中看板：整批原子软删（任一不存在则整批失败并提示具体原因） */
async function handleBatchDelete(): Promise<void> {
  const ids = [...selectedIds.value];
  if (ids.length === 0) {
    return;
  }
  try {
    await ElMessageBox.confirm(
      `确定删除选中的 ${ids.length} 个看板吗？删除后可在回收站中恢复；仅软删看板定义，不会影响数据源表单及其数据。`,
      '批量删除看板',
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
    await batchDeleteDashboards(ids);
    ElMessage.success('已删除选中的看板');
    await reloadAfterBatchDelete(ids.length);
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '删除失败，请稍后重试');
  }
}
</script>

<template>
  <div class="dashboard-manage-page" data-testid="dashboard-manage-page">
    <header class="manage-toolbar">
      <div class="manage-toolbar-left">
        <el-input
          v-model="keywordInput"
          class="manage-search"
          placeholder="搜索看板名称"
          clearable
          size="small"
          data-testid="dashboard-search-input"
          @keyup.enter="search"
        />
        <el-button size="small" data-testid="dashboard-search-btn" @click="search">搜索</el-button>
        <el-button size="small" data-testid="dashboard-reset-btn" @click="reset()">重置</el-button>
      </div>
      <div class="manage-toolbar-right">
        <el-button
          v-if="canDelete"
          type="danger"
          size="small"
          :disabled="selectedCount === 0"
          data-testid="dashboard-batch-delete-btn"
          @click="handleBatchDelete"
        >
          批量删除
        </el-button>
        <el-button v-if="canAdd" type="primary" size="small" data-testid="dashboard-create-btn" @click="openCreate">
          新增看板
        </el-button>
      </div>
    </header>

    <div v-if="loadError" class="manage-error" data-testid="dashboard-load-error">
      <span>{{ loadError }}</span>
      <el-button size="small" type="primary" @click="load">重新加载</el-button>
    </div>

    <template v-else>
      <el-table
        :ref="setTableRef"
        v-loading="loading"
        :data="dashboards"
        :default-sort="defaultSort"
        row-key="id"
        size="small"
        border
        empty-text="暂无看板，点击「新增看板」创建"
        data-testid="dashboard-table"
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
          label="看板名称"
          sortable="custom"
          :sort-orders="sortOrdersFor('name')"
          :width="tablePrefs.columnWidth('name')"
          :min-width="tablePrefs.columnWidth('name') ? undefined : 160"
          show-overflow-tooltip
        />
        <el-table-column
          column-key="chartCount"
          label="图表数"
          :width="tablePrefs.columnWidth('chartCount') ?? 90"
          align="center"
        >
          <template #default="{ row }">{{ row.charts.length }}</template>
        </el-table-column>
        <el-table-column
          column-key="chartSummary"
          label="图表组成"
          :width="tablePrefs.columnWidth('chartSummary')"
          :min-width="tablePrefs.columnWidth('chartSummary') ? undefined : 200"
          show-overflow-tooltip
        >
          <template #default="{ row }">
            <span>{{ chartSummary(row.charts) }}</span>
          </template>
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
        <el-table-column v-if="canEdit || canDelete" label="操作" width="130" align="center" fixed="right">
          <template #default="{ row }">
            <div class="row-actions">
              <el-button
                v-if="canEdit"
                size="small"
                link
                type="primary"
                data-testid="dashboard-edit-btn"
                @click="openEdit(row)"
              >
                编辑
              </el-button>
              <el-button
                v-if="canDelete"
                size="small"
                link
                type="danger"
                data-testid="dashboard-delete-btn"
                @click="handleDelete(row)"
              >
                删除
              </el-button>
            </div>
          </template>
        </el-table-column>
      </el-table>

      <footer class="list-footer">
        <ListSelectionBar v-if="canDelete" :count="selectedCount" testid="dashboard" @clear="clearSelection" />
        <ListPagination
          :page="page"
          :page-size="pageSize"
          :total="total"
          testid="dashboard"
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
</style>
