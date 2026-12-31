<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  fetchRecycleFiles,
  purgeAllRecycleFiles,
  purgeRecycleFile,
  restoreAllRecycleFiles,
  restoreRecycleFile,
} from '@/api/recycle';
import { ApiError } from '@/api/http';
import ListPagination from '@/components/ListPagination.vue';
import { useColumnSort, type TableSortHandle } from '@/composables/useColumnSort';
import { usePagedList } from '@/composables/usePagedList';
import { useAuthStore } from '@/stores/auth';
import { formatFileSize } from '@/views/file/file-utils';
import type { MenuItem, RecycleFileItem } from '@/types/api';
import { doubleConfirm } from './recycle-confirm';

/**
 * 回收站「文件」页签：展示全部已删除的文件（内置应用数据，所有拥有回收站菜单权限的用户可见，不论删除人）。
 * 列表列为名称、原文件夹路径、大小、删除人、删除时间；原文件夹已被删除时路径显示「根目录」（恢复时回到根目录）。
 * 行操作 恢复 / 彻底删除 按固定按钮权限 menu:<menuId>:restoreBuiltin|purgeBuiltin 显隐；顶部 全部恢复 / 全部删除 为强二次确认；
 * 彻底删除文件会删除元数据行与服务器磁盘物理文件；分页默认每页 10 条。
 */
const props = defineProps<{
  menu: MenuItem;
}>();

const auth = useAuthStore();
const canRestore = computed(() => auth.hasMenuButton(props.menu.id, 'restoreBuiltin'));
const canPurge = computed(() => auth.hasMenuButton(props.menu.id, 'purgeBuiltin'));

const tableRef = ref<TableSortHandle | null>(null);
/**
 * 列排序（ADR-0026）：默认 deletedAt 倒序（最新删除在前，回收站条目无 createdAt 列）；
 * 点击列头 asc → desc → 取消回默认；不持久化；排序变化重置到第 1 页并重新加载（服务端排序）。
 */
const {
  sortField,
  sortOrder,
  defaultSort,
  sortOrdersFor,
  handleSortChange: applySortChange,
  restoreDefaultSortIndicator,
} = useColumnSort({
  defaultField: 'deletedAt',
  onChange: () => {
    page.value = 1;
    void load();
  },
});

/** 列头排序变化：更新排序状态并重新加载；取消排序后恢复默认列表头指示器 */
function handleTableSortChange(payload: { prop?: string | null; order?: string | null } | null): void {
  applySortChange(payload);
  if (!payload?.order) {
    restoreDefaultSortIndicator(tableRef.value);
  }
}

const { items, total, page, pageSize, tablePrefs, loading, loadError, load, handlePageChange, handlePageSizeChange } =
  usePagedList<RecycleFileItem>(
    (query) =>
      fetchRecycleFiles({
        page: query.page,
        pageSize: query.pageSize,
        sortField: sortField.value,
        sortOrder: sortOrder.value,
      }),
    '回收站文件加载失败，请稍后重试',
    { tableKey: 'builtin:recycle-bin:files' },
  );

onMounted(() => {
  void load();
});

/** 刷新（父级切回本页签时调用） */
async function refresh(): Promise<void> {
  await load();
}

defineExpose({ refresh });

/** 原文件夹路径展示：路径为空表示原文件夹已被删除，恢复时回到根目录 */
function folderPathText(row: RecycleFileItem): string {
  return row.folderPath.length > 0 ? row.folderPath.join(' / ') : '根目录';
}

/** 单条移除后刷新：当前页被删空且不是第 1 页时回退一页 */
async function reloadAfterRemove(removed: number): Promise<void> {
  if (page.value > 1 && items.value.length <= removed) {
    page.value -= 1;
  }
  await load();
}

async function handleRestore(row: RecycleFileItem): Promise<void> {
  try {
    await restoreRecycleFile(row.id);
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '恢复失败，请稍后重试');
    return;
  }
  ElMessage.success('文件已恢复');
  await reloadAfterRemove(1);
}

async function handlePurge(row: RecycleFileItem): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `确定彻底删除「${row.name}」？文件元数据与服务器磁盘文件将被永久删除，不可恢复。`,
      '彻底删除文件',
      {
        type: 'warning',
        confirmButtonText: '彻底删除',
        cancelButtonText: '取消',
      },
    );
  } catch {
    return;
  }
  try {
    await purgeRecycleFile(row.id);
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '彻底删除失败，请稍后重试');
    return;
  }
  ElMessage.success('文件已彻底删除');
  await reloadAfterRemove(1);
}

async function handleRestoreAll(): Promise<void> {
  if (total.value === 0) {
    return;
  }
  const count = total.value;
  const confirmed = await doubleConfirm({
    firstTitle: '全部恢复',
    firstMessage: `确定恢复回收站中的全部 ${count} 个文件？恢复后文件回到原文件夹（原文件夹不存在则回到根目录）。`,
    firstConfirmText: '继续',
    secondTitle: '确认全部恢复',
    secondMessage: `再次确认：将恢复全部 ${count} 个文件。`,
    secondConfirmText: '确认恢复',
  });
  if (!confirmed) {
    return;
  }
  try {
    const result = await restoreAllRecycleFiles();
    ElMessage.success(`已恢复 ${result.restored} 个文件`);
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '全部恢复失败，请稍后重试');
    return;
  }
  page.value = 1;
  await load();
}

async function handlePurgeAll(): Promise<void> {
  if (total.value === 0) {
    return;
  }
  const count = total.value;
  const confirmed = await doubleConfirm({
    firstTitle: '全部彻底删除',
    firstMessage: `确定彻底删除回收站中的全部 ${count} 个文件？文件元数据与服务器磁盘文件将被永久删除，不可恢复。`,
    firstConfirmText: '继续',
    secondTitle: '最终确认：全部彻底删除',
    secondMessage: `再次确认：将彻底删除全部 ${count} 个文件及其服务器磁盘文件，此操作不可恢复！`,
    secondConfirmText: '彻底删除',
  });
  if (!confirmed) {
    return;
  }
  try {
    const result = await purgeAllRecycleFiles();
    ElMessage.success(`已彻底删除 ${result.purged} 个文件`);
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '全部删除失败，请稍后重试');
    return;
  }
  page.value = 1;
  await load();
}
</script>

<template>
  <div class="recycle-panel" data-testid="recycle-files-panel">
    <div class="recycle-toolbar">
      <span class="recycle-total" data-testid="recycle-files-total">共 {{ total }} 个文件</span>
      <div class="recycle-toolbar-actions">
        <el-button
          v-if="canRestore"
          size="small"
          type="primary"
          plain
          :disabled="total === 0"
          data-testid="recycle-files-restore-all-btn"
          @click="handleRestoreAll"
        >
          全部恢复
        </el-button>
        <el-button
          v-if="canPurge"
          size="small"
          type="danger"
          plain
          :disabled="total === 0"
          data-testid="recycle-files-purge-all-btn"
          @click="handlePurgeAll"
        >
          全部删除
        </el-button>
      </div>
    </div>

    <div v-if="loadError" class="manage-error" data-testid="recycle-files-load-error">
      <span>{{ loadError }}</span>
      <el-button size="small" type="primary" @click="load">重新加载</el-button>
    </div>

    <template v-else>
      <el-table
        ref="tableRef"
        v-loading="loading"
        :data="items"
        row-key="id"
        :default-sort="defaultSort"
        size="small"
        border
        empty-text="回收站暂无已删除的文件"
        data-testid="recycle-files-table"
        @header-dragend="tablePrefs.handleHeaderDragend"
        @sort-change="handleTableSortChange"
      >
        <el-table-column
          column-key="name"
          prop="name"
          label="名称"
          sortable="custom"
          :sort-orders="sortOrdersFor('name')"
          :width="tablePrefs.columnWidth('name')"
          :min-width="tablePrefs.columnWidth('name') ? undefined : 180"
          show-overflow-tooltip
        >
          <template v-slot:default="{ row }">
            <span class="recycle-file-name" data-testid="recycle-file-name">{{ row.name }}</span>
          </template>
        </el-table-column>
        <el-table-column
          column-key="folderPath"
          label="原文件夹路径"
          :width="tablePrefs.columnWidth('folderPath')"
          :min-width="tablePrefs.columnWidth('folderPath') ? undefined : 180"
          show-overflow-tooltip
        >
          <template v-slot:default="{ row }">
            <span class="recycle-folder-path" data-testid="recycle-file-folder-path">{{ folderPathText(row) }}</span>
          </template>
        </el-table-column>
        <el-table-column
          column-key="size"
          prop="size"
          label="大小"
          sortable="custom"
          :sort-orders="sortOrdersFor('size')"
          :width="tablePrefs.columnWidth('size') ?? 100"
          align="right"
        >
          <template v-slot:default="{ row }">
            <span data-testid="recycle-file-size">{{ formatFileSize(row.size) }}</span>
          </template>
        </el-table-column>
        <el-table-column
          column-key="deletedBy"
          prop="deletedBy"
          label="删除人"
          sortable="custom"
          :sort-orders="sortOrdersFor('deletedBy')"
          :width="tablePrefs.columnWidth('deletedBy') ?? 140"
          show-overflow-tooltip
        >
          <template v-slot:default="{ row }">
            <span data-testid="recycle-file-deleted-by">{{ row.deletedByName ?? '—' }}</span>
          </template>
        </el-table-column>
        <el-table-column
          column-key="deletedAt"
          prop="deletedAt"
          label="删除时间"
          sortable="custom"
          :sort-orders="sortOrdersFor('deletedAt')"
          :width="tablePrefs.columnWidth('deletedAt') ?? 180"
          show-overflow-tooltip
        >
          <template v-slot:default="{ row }">
            <span data-testid="recycle-file-deleted-at">{{ row.deletedAt ?? '—' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="160" align="center" fixed="right">
          <template v-slot:default="{ row }">
            <div class="row-actions">
              <el-button
                v-if="canRestore"
                size="small"
                link
                type="primary"
                data-testid="recycle-file-restore-btn"
                @click="handleRestore(row)"
              >
                恢复
              </el-button>
              <el-button
                v-if="canPurge"
                size="small"
                link
                type="danger"
                data-testid="recycle-file-purge-btn"
                @click="handlePurge(row)"
              >
                彻底删除
              </el-button>
            </div>
          </template>
        </el-table-column>
      </el-table>
      <footer class="list-footer">
        <ListPagination
          :page="page"
          :page-size="pageSize"
          :total="total"
          testid="recycle-files"
          @page-change="handlePageChange"
          @size-change="handlePageSizeChange"
        />
      </footer>
    </template>
  </div>
</template>

<style scoped>
.recycle-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  user-select: text;
}

.recycle-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.recycle-toolbar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.recycle-total {
  font-size: 13px;
  color: var(--lc-text-3);
}

.recycle-file-name {
  font-weight: 600;
  color: var(--lc-text);
}

.recycle-folder-path {
  color: var(--lc-text-3);
}
</style>
