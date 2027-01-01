<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { batchDeleteFlows, deleteFlow, fetchFlowDesignerOptions, fetchFlows } from '@/api/flows';
import { ApiError } from '@/api/http';
import ListPagination from '@/components/ListPagination.vue';
import ListSelectionBar from '@/components/ListSelectionBar.vue';
import { usePagedList } from '@/composables/usePagedList';
import { useColumnSort } from '@/composables/useColumnSort';
import { useAuthStore } from '@/stores/auth';
import { useDesktopStore } from '@/stores/desktop';
import type { FlowItem, MenuItem } from '@/types/api';

/**
 * 流程设计列表页：在「流程设计」内置菜单的窗口中渲染
 * （table：搜索/数据源筛选/分页/勾选批量删除/新增/编辑/删除）。新增/编辑在当前窗口打开流程设计器子标签并自动最大化窗口，保存即生效。
 */
const props = defineProps<{
  menu: MenuItem;
}>();

const desktop = useDesktopStore();
const auth = useAuthStore();

const canAdd = computed(() => auth.hasMenuButton(props.menu.id, 'add'));
const canEdit = computed(() => auth.hasMenuButton(props.menu.id, 'edit'));
const canDelete = computed(() => auth.hasMenuButton(props.menu.id, 'delete'));
/** 数据源（绑定表单）筛选：'' 表示全部 */
const filterFormId = ref<number | ''>('');
const formOptions = ref<Array<{ id: number; name: string }>>([]);

const {
  items: flows,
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
} = usePagedList<FlowItem>(
  (query) => {
    const params = { ...query, ...sortQuery.value };
    return fetchFlows(filterFormId.value === '' ? params : { ...params, formId: filterFormId.value });
  },
  '流程加载失败，请稍后重试',
  { tableKey: 'builtin:flow-design' },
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
    const options = await fetchFlowDesignerOptions();
    formOptions.value = options.forms.map((form) => ({ id: form.id, name: form.name }));
  } catch {
    // 数据源下拉候选项加载失败不阻断流程列表展示
  }
}

async function reloadAll(): Promise<void> {
  await Promise.all([load(), loadOptions()]);
}

let unsubscribeSaved: (() => void) | null = null;

onMounted(() => {
  unsubscribeSaved = desktop.onTabSaved(props.menu.id, (detail) => {
    if (detail.kind === 'flow-designer') {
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
  desktop.openDesignerTab(props.menu.id, 'flow-designer', { maximize: true });
}

function openEdit(flow: FlowItem): void {
  desktop.openDesignerTab(props.menu.id, 'flow-designer', {
    targetId: flow.id,
    name: flow.name,
    data: flow,
    maximize: true,
  });
}

async function handleDelete(flow: FlowItem): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `确定删除流程「${flow.name}」吗？删除后可在回收站中恢复，不影响审批中的流程实例（实例使用发起时的流程定义快照）。`,
      '删除流程',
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
    await deleteFlow(flow.id);
    ElMessage.success('流程已删除');
    await load();
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '删除失败，请稍后重试');
  }
}

/** 批量删除选中流程：整批原子软删（任一不存在则整批失败并提示具体原因） */
async function handleBatchDelete(): Promise<void> {
  const ids = [...selectedIds.value];
  if (ids.length === 0) {
    return;
  }
  try {
    await ElMessageBox.confirm(
      `确定删除选中的 ${ids.length} 个流程吗？删除后可在回收站中恢复，不影响审批中的流程实例（实例使用发起时的流程定义快照）。`,
      '批量删除流程',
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
    await batchDeleteFlows(ids);
    ElMessage.success('已删除选中的流程');
    await reloadAfterBatchDelete(ids.length);
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '删除失败，请稍后重试');
  }
}

function formLabel(flow: FlowItem): string {
  if (flow.formName) return flow.formName;
  return flow.formId === null ? '未绑定' : `#${flow.formId}`;
}
</script>

<template>
  <div class="flow-manage-page" data-testid="flow-manage-page" :data-menu-code="props.menu.code ?? ''">
    <header class="manage-toolbar">
      <div class="manage-toolbar-left">
        <el-input
          v-model="keywordInput"
          class="manage-search"
          placeholder="搜索流程名称"
          clearable
          size="small"
          data-testid="flow-search-input"
          @keyup.enter="search"
        />
        <span class="manage-filter-label">数据源</span>
        <el-select
          v-model="filterFormId"
          class="manage-filter"
          size="small"
          placeholder="全部数据源"
          clearable
          filterable
          data-testid="flow-filter-source"
          @change="handleFilterChange"
        >
          <el-option label="全部数据源" :value="''" />
          <el-option v-for="form in formOptions" :key="form.id" :label="form.name" :value="form.id" />
        </el-select>
        <el-button size="small" data-testid="flow-search-btn" @click="search">搜索</el-button>
        <el-button size="small" data-testid="flow-reset-btn" @click="handleReset">重置</el-button>
      </div>
      <div class="manage-toolbar-right">
        <el-button
          v-if="canDelete"
          type="danger"
          size="small"
          :disabled="selectedCount === 0"
          data-testid="flow-batch-delete-btn"
          @click="handleBatchDelete"
        >
          批量删除
        </el-button>
        <el-button v-if="canAdd" type="primary" size="small" data-testid="flow-create-btn" @click="openCreate">
          新增流程
        </el-button>
      </div>
    </header>

    <div v-if="loadError" class="manage-error" data-testid="flow-load-error">
      <span>{{ loadError }}</span>
      <el-button size="small" type="primary" @click="reloadAll">重新加载</el-button>
    </div>

    <template v-else>
      <el-table
        :ref="setTableRef"
        v-loading="loading"
        :data="flows"
        :default-sort="defaultSort"
        row-key="id"
        size="small"
        border
        empty-text="暂无流程，点击「新增流程」创建"
        data-testid="flow-table"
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
          label="流程名称"
          sortable="custom"
          :sort-orders="sortOrdersFor('name')"
          :width="tablePrefs.columnWidth('name')"
          :min-width="tablePrefs.columnWidth('name') ? undefined : 160"
          show-overflow-tooltip
        >
          <template #default="{ row }">
            <span>{{ row.name }}</span>
            <el-tag
              v-if="row.legacy"
              size="small"
              type="warning"
              class="legacy-tag"
              data-testid="flow-legacy-tag"
              title="旧流程定义，打开设计器需按新模型重新设计"
            >
              需重新设计
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column
          column-key="form"
          label="绑定表单"
          :width="tablePrefs.columnWidth('form')"
          :min-width="tablePrefs.columnWidth('form') ? undefined : 140"
          show-overflow-tooltip
        >
          <template #default="{ row }">
            <span>{{ formLabel(row) }}</span>
          </template>
        </el-table-column>
        <el-table-column
          column-key="nodeCount"
          label="节点数"
          :width="tablePrefs.columnWidth('nodeCount') ?? 80"
          align="center"
        >
          <template #default="{ row }">{{ row.definition.nodes.length }}</template>
        </el-table-column>
        <el-table-column
          column-key="approvalCount"
          label="审批节点"
          :width="tablePrefs.columnWidth('approvalCount') ?? 90"
          align="center"
        >
          <template #default="{ row }">
            {{ row.definition.nodes.filter((node: { type: string }) => node.type === 'approval').length }}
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
                data-testid="flow-edit-btn"
                @click="openEdit(row)"
              >
                编辑
              </el-button>
              <el-button
                v-if="canDelete"
                size="small"
                link
                type="danger"
                data-testid="flow-delete-btn"
                @click="handleDelete(row)"
              >
                删除
              </el-button>
            </div>
          </template>
        </el-table-column>
      </el-table>

      <footer class="list-footer">
        <ListSelectionBar v-if="canDelete" :count="selectedCount" testid="flow" @clear="clearSelection" />
        <ListPagination
          :page="page"
          :page-size="pageSize"
          :total="total"
          testid="flow"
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

.legacy-tag {
  margin-left: 6px;
}
</style>
