<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { batchDeleteForms, deleteForm, fetchForms } from '@/api/forms';
import { ApiError } from '@/api/http';
import ListPagination from '@/components/ListPagination.vue';
import ListSelectionBar from '@/components/ListSelectionBar.vue';
import { usePagedList } from '@/composables/usePagedList';
import { useColumnSort } from '@/composables/useColumnSort';
import { useAuthStore } from '@/stores/auth';
import { useDesktopStore } from '@/stores/desktop';
import type { FormItem, MenuItem } from '@/types/api';

/**
 * 表单设计列表页：在「表单设计」内置菜单的窗口中渲染（table：搜索/重置/分页/勾选批量删除/新增/编辑/软删）。
 * 新增/编辑在当前窗口打开设计器子标签（携带编辑对象快照）；设计器保存成功后子标签自动关闭并刷新列表。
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
  items: forms,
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
} = usePagedList<FormItem>((query) => fetchForms({ ...query, ...sortQuery.value }), '表单加载失败，请稍后重试', {
  tableKey: 'builtin:form-design',
});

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
    if (detail.kind === 'form-designer') {
      void load();
    }
  });
  void load();
});

onUnmounted(() => {
  unsubscribeSaved?.();
});

function openCreate(): void {
  desktop.openDesignerTab(props.menu.id, 'form-designer', { maximize: true });
}

function openEdit(form: FormItem): void {
  desktop.openDesignerTab(props.menu.id, 'form-designer', {
    targetId: form.id,
    name: form.name,
    data: form,
    maximize: true,
  });
}

async function handleDelete(form: FormItem): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `确定删除表单「${form.name}」吗？删除后可在回收站中恢复；仅软删表单定义，不会删除已建的业务表与已有数据。`,
      '删除表单',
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
    await deleteForm(form.id);
    ElMessage.success('表单已删除');
    await load();
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '删除失败，请稍后重试');
  }
}

/** 批量删除选中表单：整批原子软删（任一不存在则整批失败并提示具体原因）；不删除业务表 */
async function handleBatchDelete(): Promise<void> {
  const ids = [...selectedIds.value];
  if (ids.length === 0) {
    return;
  }
  try {
    await ElMessageBox.confirm(
      `确定删除选中的 ${ids.length} 个表单吗？删除后可在回收站中恢复；仅软删表单定义，不会删除已建的业务表与已有数据。`,
      '批量删除表单',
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
    await batchDeleteForms(ids);
    ElMessage.success('已删除选中的表单');
    await reloadAfterBatchDelete(ids.length);
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '删除失败，请稍后重试');
  }
}
</script>

<template>
  <div class="form-manage-page" data-testid="form-manage-page">
    <header class="manage-toolbar">
      <div class="manage-toolbar-left">
        <el-input
          v-model="keywordInput"
          class="manage-search"
          placeholder="搜索表单名称或表名"
          clearable
          size="small"
          data-testid="form-search-input"
          @keyup.enter="search"
        />
        <el-button size="small" data-testid="form-search-btn" @click="search">搜索</el-button>
        <el-button size="small" data-testid="form-reset-btn" @click="reset()">重置</el-button>
      </div>
      <div class="manage-toolbar-right">
        <el-button
          v-if="canDelete"
          type="danger"
          size="small"
          :disabled="selectedCount === 0"
          data-testid="form-batch-delete-btn"
          @click="handleBatchDelete"
        >
          批量删除
        </el-button>
        <el-button v-if="canAdd" type="primary" size="small" data-testid="form-create-btn" @click="openCreate">
          新增表单
        </el-button>
      </div>
    </header>

    <div v-if="loadError" class="manage-error" data-testid="form-load-error">
      <span>{{ loadError }}</span>
      <el-button size="small" type="primary" @click="load">重新加载</el-button>
    </div>

    <template v-else>
      <el-table
        :ref="setTableRef"
        v-loading="loading"
        :data="forms"
        :default-sort="defaultSort"
        row-key="id"
        size="small"
        border
        empty-text="暂无匹配的表单"
        data-testid="form-table"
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
          label="表单名称"
          sortable="custom"
          :sort-orders="sortOrdersFor('name')"
          :width="tablePrefs.columnWidth('name')"
          :min-width="tablePrefs.columnWidth('name') ? undefined : 140"
          show-overflow-tooltip
        />
        <el-table-column
          prop="tableName"
          column-key="tableName"
          label="业务表名"
          sortable="custom"
          :sort-orders="sortOrdersFor('tableName')"
          :width="tablePrefs.columnWidth('tableName')"
          :min-width="tablePrefs.columnWidth('tableName') ? undefined : 150"
          show-overflow-tooltip
        >
          <template #default="{ row }">
            <code class="form-table-name">{{ row.tableName }}</code>
          </template>
        </el-table-column>
        <el-table-column
          column-key="fieldCount"
          label="字段数"
          :width="tablePrefs.columnWidth('fieldCount') ?? 80"
          align="center"
        >
          <template #default="{ row }">{{ row.fields.length }}</template>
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
                data-testid="form-edit-btn"
                @click="openEdit(row)"
              >
                编辑
              </el-button>
              <el-button
                v-if="canDelete"
                size="small"
                link
                type="danger"
                data-testid="form-delete-btn"
                @click="handleDelete(row)"
              >
                删除
              </el-button>
            </div>
          </template>
        </el-table-column>
      </el-table>

      <footer class="list-footer">
        <ListSelectionBar v-if="canDelete" :count="selectedCount" testid="form" @clear="clearSelection" />
        <ListPagination
          :page="page"
          :page-size="pageSize"
          :total="total"
          testid="form"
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

.form-table-name {
  font-size: 12px;
  color: var(--lc-text-3);
}
</style>
