<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  fetchRecycleBuiltin,
  purgeAllRecycleBuiltin,
  purgeRecycleBuiltin,
  restoreAllRecycleBuiltin,
  restoreRecycleBuiltin,
} from '@/api/recycle';
import { ApiError } from '@/api/http';
import ListPagination from '@/components/ListPagination.vue';
import { useColumnSort, type TableSortHandle } from '@/composables/useColumnSort';
import { usePagedList } from '@/composables/usePagedList';
import { useAuthStore } from '@/stores/auth';
import type { MenuItem, RecycleBuiltinItem } from '@/types/api';
import { doubleConfirm } from './recycle-confirm';

/**
 * 回收站「内置应用」页签：展示全部内置应用删除的实体（用户、角色、部门、菜单、表单/视图/流程/看板定义、文件夹；
 * 内置应用数据，所有拥有回收站菜单权限的用户可见，不论删除人）。
 * 列表列为所属应用、类型、名称、删除人、删除时间；行操作仅 恢复 / 彻底删除（不提供查看详情，恢复后到对应应用查看），
 * 按固定按钮权限 menu:<menuId>:restoreBuiltin|purgeBuiltin 显隐；顶部 全部恢复 / 全部删除 为强二次确认；分页默认每页 10 条。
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
  usePagedList<RecycleBuiltinItem>(
    (query) =>
      fetchRecycleBuiltin({
        page: query.page,
        pageSize: query.pageSize,
        sortField: sortField.value,
        sortOrder: sortOrder.value,
      }),
    '回收站内置应用数据加载失败，请稍后重试',
    { tableKey: 'builtin:recycle-bin:builtin' },
  );

onMounted(() => {
  void load();
});

/** 刷新（父级切回本页签时调用） */
async function refresh(): Promise<void> {
  await load();
}

defineExpose({ refresh });

function rowKey(row: RecycleBuiltinItem): string {
  return `${row.type}-${row.id}`;
}

/** 单条移除后刷新：当前页被删空且不是第 1 页时回退一页 */
async function reloadAfterRemove(removed: number): Promise<void> {
  if (page.value > 1 && items.value.length <= removed) {
    page.value -= 1;
  }
  await load();
}

async function handleRestore(row: RecycleBuiltinItem): Promise<void> {
  try {
    await restoreRecycleBuiltin(row.type, row.id);
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '恢复失败，请稍后重试');
    return;
  }
  ElMessage.success('已恢复');
  await reloadAfterRemove(1);
}

async function handlePurge(row: RecycleBuiltinItem): Promise<void> {
  try {
    await ElMessageBox.confirm(`确定彻底删除「${row.name}」？彻底删除后数据永久移除，不可恢复。`, '彻底删除', {
      type: 'warning',
      confirmButtonText: '彻底删除',
      cancelButtonText: '取消',
    });
  } catch {
    return;
  }
  try {
    await purgeRecycleBuiltin(row.type, row.id);
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '彻底删除失败，请稍后重试');
    return;
  }
  ElMessage.success('已彻底删除');
  await reloadAfterRemove(1);
}

async function handleRestoreAll(): Promise<void> {
  if (total.value === 0) {
    return;
  }
  const count = total.value;
  const confirmed = await doubleConfirm({
    firstTitle: '全部恢复',
    firstMessage: `确定恢复回收站中的全部 ${count} 条内置应用数据？包含所有人删除的条目；恢复后回到对应应用（原上级不存在时降级恢复）。`,
    firstConfirmText: '继续',
    secondTitle: '确认全部恢复',
    secondMessage: `再次确认：将恢复全部 ${count} 条内置应用数据。`,
    secondConfirmText: '确认恢复',
  });
  if (!confirmed) {
    return;
  }
  try {
    const result = await restoreAllRecycleBuiltin();
    ElMessage.success(`已恢复 ${result.restored} 条数据`);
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
    firstMessage: `确定彻底删除回收站中的全部 ${count} 条内置应用数据？包含所有人删除的条目；彻底删除后不可恢复，表单定义仅删除定义元数据、不删除业务数据表。`,
    firstConfirmText: '继续',
    secondTitle: '最终确认：全部彻底删除',
    secondMessage: `再次确认：将彻底删除全部 ${count} 条内置应用数据，此操作不可恢复！`,
    secondConfirmText: '彻底删除',
  });
  if (!confirmed) {
    return;
  }
  try {
    const result = await purgeAllRecycleBuiltin();
    ElMessage.success(`已彻底删除 ${result.purged} 条数据`);
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '全部删除失败，请稍后重试');
    return;
  }
  page.value = 1;
  await load();
}
</script>

<template>
  <div class="recycle-panel" data-testid="recycle-builtin-panel">
    <div class="recycle-toolbar">
      <span class="recycle-total" data-testid="recycle-builtin-total">共 {{ total }} 条数据</span>
      <div class="recycle-toolbar-actions">
        <el-button
          v-if="canRestore"
          size="small"
          type="primary"
          plain
          :disabled="total === 0"
          data-testid="recycle-builtin-restore-all-btn"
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
          data-testid="recycle-builtin-purge-all-btn"
          @click="handlePurgeAll"
        >
          全部删除
        </el-button>
      </div>
    </div>

    <div v-if="loadError" class="manage-error" data-testid="recycle-builtin-load-error">
      <span>{{ loadError }}</span>
      <el-button size="small" type="primary" @click="load">重新加载</el-button>
    </div>

    <template v-else>
      <el-table
        ref="tableRef"
        v-loading="loading"
        :data="items"
        :row-key="rowKey"
        :default-sort="defaultSort"
        size="small"
        border
        empty-text="回收站暂无已删除的内置应用数据"
        data-testid="recycle-builtin-table"
        @header-dragend="tablePrefs.handleHeaderDragend"
        @sort-change="handleTableSortChange"
      >
        <el-table-column
          column-key="appName"
          label="所属应用"
          :width="tablePrefs.columnWidth('appName') ?? 120"
          show-overflow-tooltip
        >
          <template v-slot:default="{ row }">
            <span data-testid="recycle-builtin-app-name">{{ row.appName }}</span>
          </template>
        </el-table-column>
        <el-table-column
          column-key="typeName"
          label="类型"
          :width="tablePrefs.columnWidth('typeName') ?? 90"
          show-overflow-tooltip
        >
          <template v-slot:default="{ row }">
            <span data-testid="recycle-builtin-type">{{ row.typeName }}</span>
          </template>
        </el-table-column>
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
            <span class="recycle-builtin-name" data-testid="recycle-builtin-name">{{ row.name }}</span>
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
            <span data-testid="recycle-builtin-deleted-by">{{ row.deletedByName ?? '—' }}</span>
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
            <span data-testid="recycle-builtin-deleted-at">{{ row.deletedAt ?? '—' }}</span>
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
                data-testid="recycle-builtin-restore-btn"
                @click="handleRestore(row)"
              >
                恢复
              </el-button>
              <el-button
                v-if="canPurge"
                size="small"
                link
                type="danger"
                data-testid="recycle-builtin-purge-btn"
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
          testid="recycle-builtin"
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

.recycle-builtin-name {
  font-weight: 600;
  color: var(--lc-text);
}
</style>
