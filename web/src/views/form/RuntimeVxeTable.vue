<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import type { FormField, FormTableRow } from '@/types/api';
import { loadTableRows, tableConfigOf, tableRowKey } from './data-table';

/**
 * VXE 数据表格运行时（fcVxeDataTable，vxe-table + vxe-pc-ui）：
 * 按 tableConfig 支持列配置 / 静态数据或接口数据 / 前端分页（vxe-pager）/ 勾选或单选（选择）/ 排序 / 树表（children）。
 * 字段值为选中行的行键数组（与 dataTable 一致）。
 */
const props = defineProps<{
  field: FormField;
  modelValue?: Array<string | number> | null;
  disabled?: boolean;
  testid?: string;
}>();

const emit = defineEmits<{
  (event: 'update:modelValue', value: Array<string | number>): void;
}>();

interface VxeTableExposed {
  getCheckboxRecords?: () => FormTableRow[];
  setCheckboxRow?: (rows: FormTableRow[], checked: boolean) => void;
  clearCheckboxRow?: () => void;
}

const tableRef = ref<VxeTableExposed | null>(null);
const config = computed(() => tableConfigOf(props.field));
const rows = ref<FormTableRow[]>([]);
const loading = ref(false);
const loadError = ref('');
const page = ref(1);

const selectedKeys = computed<Array<string | number>>(() => (Array.isArray(props.modelValue) ? props.modelValue : []));
const total = computed(() => rows.value.length);
const pagedRows = computed(() => {
  const size = config.value.pageSize;
  if (!size || size <= 0 || total.value <= size) return rows.value;
  const start = (page.value - 1) * size;
  return rows.value.slice(start, start + size);
});

const checkboxConfig = computed(() => ({
  // vxe 类型声明为 string[] | number[]；实际行键可为混合类型，回显由 setCheckboxRow 兜底同步
  checkRowKeys: selectedKeys.value as Array<string | number> as string[],
  trigger: 'row' as const,
}));

function syncCheckboxFromValue(): void {
  const table = tableRef.value;
  if (!table || !table.setCheckboxRow) return;
  const keys = selectedKeys.value;
  const pick = (list: FormTableRow[]): FormTableRow[] => {
    const matched: FormTableRow[] = [];
    for (const row of list) {
      if (keys.includes(tableRowKey(row, config.value.rowKey))) {
        matched.push(row);
      }
      const children = row.children;
      if (Array.isArray(children)) {
        matched.push(...pick(children as FormTableRow[]));
      }
    }
    return matched;
  };
  table.clearCheckboxRow?.();
  const matched = pick(rows.value);
  if (matched.length > 0) {
    table.setCheckboxRow(matched, true);
  }
}

async function reload(): Promise<void> {
  loading.value = true;
  loadError.value = '';
  try {
    rows.value = await loadTableRows(config.value);
    await nextTick();
    syncCheckboxFromValue();
  } catch {
    loadError.value = '数据加载失败';
    rows.value = [];
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  void reload();
});

watch(
  () => props.field.tableConfig,
  () => {
    page.value = 1;
    void reload();
  },
  { deep: true },
);

watch(selectedKeys, () => {
  void nextTick(() => syncCheckboxFromValue());
});

function emitSelectionFromTable(): void {
  const table = tableRef.value;
  const records = table && table.getCheckboxRecords ? table.getCheckboxRecords() : [];
  const keys = records
    .map((row) => tableRowKey(row, config.value.rowKey))
    .filter((key): key is string | number => key !== '');
  emit('update:modelValue', keys);
}

function handleCheckboxChange(): void {
  emitSelectionFromTable();
}

function handleCheckboxAll(): void {
  emitSelectionFromTable();
}

function toggleSingle(row: FormTableRow): void {
  if (props.disabled) return;
  const key = tableRowKey(row, config.value.rowKey);
  if (key === '') return;
  emit('update:modelValue', selectedKeys.value.includes(key) ? [] : [key]);
}

function handlePageChange(params: { currentPage?: number }): void {
  if (typeof params.currentPage === 'number') {
    page.value = params.currentPage;
  }
}
</script>

<template>
  <div class="runtime-vxe-table" :data-testid="testid">
    <vxe-table
      ref="tableRef"
      :data="pagedRows"
      :row-config="{ keyField: config.rowKey, isHover: true }"
      :tree-config="config.tree ? { children: 'children' } : undefined"
      :checkbox-config="checkboxConfig"
      :loading="loading"
      border
      size="small"
      :data-testid="`${testid}-table`"
      @checkbox-change="handleCheckboxChange"
      @checkbox-all="handleCheckboxAll"
    >
      <vxe-column
        v-if="config.selectable === 'multi'"
        type="checkbox"
        width="48"
        :disabled="disabled"
      />
      <vxe-column v-if="config.selectable === 'single'" field="__single" title="" width="48">
        <template #default="{ row }">
          <el-radio
            :model-value="selectedKeys[0] ?? ''"
            :value="tableRowKey(row, config.rowKey)"
            :disabled="disabled"
            :data-testid="`${testid}-radio-${tableRowKey(row, config.rowKey)}`"
            @change="toggleSingle(row)"
          >
            {{ '' }}
          </el-radio>
        </template>
      </vxe-column>
      <vxe-column
        v-for="column in config.columns"
        :key="column.field"
        :field="column.field"
        :title="column.label"
        :width="column.width ?? undefined"
        :sortable="column.sortable"
        show-overflow
      />
    </vxe-table>
    <div v-if="loadError" class="runtime-table-error" :data-testid="`${testid}-error`">{{ loadError }}</div>
    <el-empty
      v-else-if="!loading && rows.length === 0"
      :image-size="60"
      description="暂无数据"
      :data-testid="`${testid}-empty`"
    />
    <div v-if="config.pageSize > 0 && total > config.pageSize" class="runtime-table-pager">
      <vxe-pager
        :current-page="page"
        :page-size="config.pageSize"
        :total="total"
        :layouts="['PrevPage', 'Number', 'NextPage', 'Total']"
        size="mini"
        :data-testid="`${testid}-pager`"
        @page-change="handlePageChange"
      />
    </div>
  </div>
</template>

<style scoped>
.runtime-vxe-table {
  width: 100%;
}

.runtime-table-error {
  margin-top: 4px;
  font-size: 12px;
  color: var(--lc-danger);
}

.runtime-table-pager {
  display: flex;
  justify-content: flex-end;
  margin-top: 8px;
}
</style>
