<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import type { FormField, FormTableRow } from '@/types/api';
import { loadTableRows, tableConfigOf, tableRowKey } from './data-table';

/**
 * 数据表格运行时（dataTable，Element Plus 表格）：列配置 / 静态数据或接口数据 / 前端分页 / 选择 / 排序。
 * 字段值为选中行的行键数组（selectable=single 时仅保留一个键；none 时不写入）。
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

async function reload(): Promise<void> {
  loading.value = true;
  loadError.value = '';
  try {
    rows.value = await loadTableRows(config.value);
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

function isSelected(row: FormTableRow): boolean {
  return selectedKeys.value.includes(tableRowKey(row, config.value.rowKey));
}

function toggleRow(row: FormTableRow): void {
  if (props.disabled || config.value.selectable === 'none') return;
  const key = tableRowKey(row, config.value.rowKey);
  if (key === '') return;
  if (config.value.selectable === 'single') {
    emit('update:modelValue', isSelected(row) ? [] : [key]);
    return;
  }
  const next = isSelected(row)
    ? selectedKeys.value.filter((item) => item !== key)
    : [...selectedKeys.value, key];
  emit('update:modelValue', next);
}
</script>

<template>
  <div class="runtime-data-table" :data-testid="testid">
    <el-table
      v-loading="loading"
      :data="pagedRows"
      :row-key="config.rowKey"
      :default-expand-all="config.tree"
      :tree-props="{ children: 'children' }"
      :highlight-current-row="config.selectable === 'single'"
      border
      size="small"
      :data-testid="`${testid}-table`"
      @row-click="toggleRow"
    >
      <el-table-column v-if="config.selectable !== 'none'" :width="48" align="center">
        <template #default="{ row }">
          <span class="runtime-table-select-cell" @click.stop>
            <el-checkbox
              v-if="config.selectable === 'multi'"
              :model-value="isSelected(row)"
              :disabled="disabled"
              :data-testid="`${testid}-check-${tableRowKey(row, config.rowKey)}`"
              @change="toggleRow(row)"
            />
            <el-radio
              v-else
              :model-value="selectedKeys[0] ?? ''"
              :value="tableRowKey(row, config.rowKey)"
              :disabled="disabled"
              :data-testid="`${testid}-radio-${tableRowKey(row, config.rowKey)}`"
              @change="toggleRow(row)"
            >
              {{ '' }}
            </el-radio>
          </span>
        </template>
      </el-table-column>
      <el-table-column
        v-for="column in config.columns"
        :key="column.field"
        :prop="column.field"
        :label="column.label"
        :width="column.width ?? undefined"
        :sortable="column.sortable ? true : false"
        show-overflow-tooltip
      />
    </el-table>
    <div v-if="loadError" class="runtime-table-error" :data-testid="`${testid}-error`">{{ loadError }}</div>
    <el-empty
      v-else-if="!loading && rows.length === 0"
      :image-size="60"
      description="暂无数据"
      :data-testid="`${testid}-empty`"
    />
    <div v-if="config.pageSize > 0 && total > config.pageSize" class="runtime-table-pager">
      <el-pagination
        v-model:current-page="page"
        :page-size="config.pageSize"
        :total="total"
        layout="total, prev, pager, next"
        size="small"
        :data-testid="`${testid}-pager`"
      />
    </div>
  </div>
</template>

<style scoped>
.runtime-data-table {
  width: 100%;
}

.runtime-table-select-cell {
  display: inline-flex;
  align-items: center;
  justify-content: center;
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
