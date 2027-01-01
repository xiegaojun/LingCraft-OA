<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  fetchRecycleRecords,
  purgeAllRecycleRecords,
  purgeRecycleRecord,
  restoreAllRecycleRecords,
  restoreRecycleRecord,
} from '@/api/recycle';
import { ApiError } from '@/api/http';
import ListPagination from '@/components/ListPagination.vue';
import { useColumnSort, type TableSortHandle } from '@/composables/useColumnSort';
import { DEFAULT_LIST_PAGE_SIZE, useTablePrefs } from '@/composables/useTablePrefs';
import { useAuthStore } from '@/stores/auth';
import { useDesktopStore } from '@/stores/desktop';
import type { MenuItem, RecycleRecordItem } from '@/types/api';
import { doubleConfirm } from './recycle-confirm';

/**
 * 回收站「数据」页签：只展示当前登录账号自己删除的表单业务记录（业务数据，含草稿，admin 同样只看自己删除的）。
 * 列表列为表单名、记录标识、应用名、删除人、删除时间；行操作 查看 / 恢复 / 彻底删除，
 * 其中 恢复 / 彻底删除 按固定按钮权限 menu:<menuId>:restoreBusiness|purgeBusiness 显隐，
 * 查看 只读打开回收站窗口内详情子标签（票 #84）；顶部 全部恢复 / 全部删除 为强二次确认；分页默认每页 10 条。
 */
const props = defineProps<{
  menu: MenuItem;
}>();

const auth = useAuthStore();
const desktop = useDesktopStore();
const canRestore = computed(() => auth.hasMenuButton(props.menu.id, 'restoreBusiness'));
const canPurge = computed(() => auth.hasMenuButton(props.menu.id, 'purgeBusiness'));

const items = ref<RecycleRecordItem[]>([]);
const total = ref(0);
const page = ref(1);
/** 表格本地偏好：回收站数据页签按「用户 + 表身份」记忆列宽与 pageSize */
const tablePrefs = useTablePrefs('builtin:recycle-bin:records');
const pageSize = ref<number>(tablePrefs.getPageSize(DEFAULT_LIST_PAGE_SIZE));
const loading = ref(false);
const loadError = ref('');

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

function rowKey(row: RecycleRecordItem): string {
  return `${row.formId}-${row.recordId}`;
}

/** 加载当前页数据（记录无全局唯一数字 id，故直接维护分页状态） */
async function load(): Promise<void> {
  loading.value = true;
  loadError.value = '';
  try {
    const result = await fetchRecycleRecords({
      page: page.value,
      pageSize: pageSize.value,
      sortField: sortField.value,
      sortOrder: sortOrder.value,
    });
    items.value = result.list;
    total.value = result.total;
    page.value = result.page;
    pageSize.value = result.pageSize;
  } catch (error) {
    loadError.value = error instanceof ApiError ? error.message : '回收站数据加载失败，请稍后重试';
  } finally {
    loading.value = false;
  }
}

function handlePageChange(nextPage: number): void {
  page.value = nextPage;
  void load();
}

function handlePageSizeChange(nextSize: number): void {
  pageSize.value = nextSize;
  tablePrefs.savePageSize(nextSize);
  page.value = 1;
  void load();
}

onMounted(() => {
  void load();
});

/** 刷新（父级切回本页签时调用） */
async function refresh(): Promise<void> {
  await load();
}

defineExpose({ refresh });

/** 单条移除后刷新：当前页被删空且不是第 1 页时回退一页 */
async function reloadAfterRemove(removed: number): Promise<void> {
  if (page.value > 1 && items.value.length <= removed) {
    page.value -= 1;
  }
  await load();
}

/** 应用名展示：多个引用菜单逗号分隔全部，无菜单引用显示「—」 */
function appNameText(row: RecycleRecordItem): string {
  return row.appNames.length > 0 ? row.appNames.join(',') : '—';
}

/** 查看：在回收站窗口内开只读详情子标签（复用表单运行时只读态：不可编辑、不可保存、无流程按钮） */
function handleView(row: RecycleRecordItem): void {
  desktop.openFormTab(props.menu.id, row.formId, row.formName, {
    recordId: row.recordId,
    readOnly: true,
    deleted: true,
  });
}

async function handleRestore(row: RecycleRecordItem): Promise<void> {
  try {
    await restoreRecycleRecord(row.formId, row.recordId);
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '恢复失败，请稍后重试');
    return;
  }
  ElMessage.success('记录已恢复');
  await reloadAfterRemove(1);
}

async function handlePurge(row: RecycleRecordItem): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `确定彻底删除「${row.recordTitle}」？彻底删除后数据将从业务表物理删除，不可恢复。`,
      '彻底删除记录',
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
    await purgeRecycleRecord(row.formId, row.recordId);
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '彻底删除失败，请稍后重试');
    return;
  }
  ElMessage.success('记录已彻底删除');
  await reloadAfterRemove(1);
}

async function handleRestoreAll(): Promise<void> {
  if (total.value === 0) {
    return;
  }
  const count = total.value;
  const confirmed = await doubleConfirm({
    firstTitle: '全部恢复',
    firstMessage: `确定恢复回收站中的全部 ${count} 条数据？恢复后记录将回到原表单并可继续使用。`,
    firstConfirmText: '继续',
    secondTitle: '确认全部恢复',
    secondMessage: `再次确认：将恢复全部 ${count} 条数据。`,
    secondConfirmText: '确认恢复',
  });
  if (!confirmed) {
    return;
  }
  try {
    const result = await restoreAllRecycleRecords();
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
    firstMessage: `确定彻底删除回收站中的全部 ${count} 条数据？彻底删除后数据将从业务表物理删除，不可恢复。`,
    firstConfirmText: '继续',
    secondTitle: '最终确认：全部彻底删除',
    secondMessage: `再次确认：将彻底删除全部 ${count} 条数据，此操作不可恢复！`,
    secondConfirmText: '彻底删除',
  });
  if (!confirmed) {
    return;
  }
  try {
    const result = await purgeAllRecycleRecords();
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
  <div class="recycle-panel" data-testid="recycle-records-panel">
    <div class="recycle-toolbar">
      <span class="recycle-total" data-testid="recycle-records-total">共 {{ total }} 条</span>
      <div class="recycle-toolbar-actions">
        <el-button
          v-if="canRestore"
          size="small"
          type="primary"
          plain
          :disabled="total === 0"
          data-testid="recycle-records-restore-all-btn"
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
          data-testid="recycle-records-purge-all-btn"
          @click="handlePurgeAll"
        >
          全部删除
        </el-button>
      </div>
    </div>

    <div v-if="loadError" class="manage-error" data-testid="recycle-records-load-error">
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
        empty-text="回收站暂无已删除的数据"
        data-testid="recycle-records-table"
        @header-dragend="tablePrefs.handleHeaderDragend"
        @sort-change="handleTableSortChange"
      >
        <el-table-column
          column-key="formName"
          prop="formName"
          label="表单名"
          sortable="custom"
          :sort-orders="sortOrdersFor('formName')"
          :width="tablePrefs.columnWidth('formName')"
          :min-width="tablePrefs.columnWidth('formName') ? undefined : 160"
          show-overflow-tooltip
        >
          <template v-slot:default="{ row }">
            <span class="recycle-form-name" data-testid="recycle-record-form-name">{{ row.formName }}</span>
          </template>
        </el-table-column>
        <el-table-column
          column-key="recordTitle"
          label="记录标识"
          :width="tablePrefs.columnWidth('recordTitle')"
          :min-width="tablePrefs.columnWidth('recordTitle') ? undefined : 200"
          show-overflow-tooltip
        >
          <template v-slot:default="{ row }">
            <span data-testid="recycle-record-title">{{ row.recordTitle }}</span>
          </template>
        </el-table-column>
        <el-table-column
          column-key="appName"
          label="应用名"
          :width="tablePrefs.columnWidth('appName')"
          :min-width="tablePrefs.columnWidth('appName') ? undefined : 160"
          show-overflow-tooltip
        >
          <!-- 本列用 v-slot:default 写法：#default 简写会被裸色棘轮误判为 #defa 十六进制色值（scripts/check-css-tokens.mjs） -->
          <template v-slot:default="{ row }">
            <span data-testid="recycle-record-app-name">{{ appNameText(row) }}</span>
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
            <span data-testid="recycle-record-deleted-by">{{ row.deletedByName ?? '—' }}</span>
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
            <span data-testid="recycle-record-deleted-at">{{ row.deletedAt ?? '—' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="200" align="center" fixed="right">
          <template v-slot:default="{ row }">
            <div class="row-actions">
              <el-button
                size="small"
                link
                type="primary"
                data-testid="recycle-record-view-btn"
                @click="handleView(row)"
              >
                查看
              </el-button>
              <el-button
                v-if="canRestore"
                size="small"
                link
                type="primary"
                data-testid="recycle-record-restore-btn"
                @click="handleRestore(row)"
              >
                恢复
              </el-button>
              <el-button
                v-if="canPurge"
                size="small"
                link
                type="danger"
                data-testid="recycle-record-purge-btn"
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
          testid="recycle-records"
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

.recycle-form-name {
  color: var(--lc-text);
}
</style>
