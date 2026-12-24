<script setup lang="ts">
import { computed, watch } from 'vue';
import type { FormField, SubFormField } from '@/types/api';
import RuntimeRowField from './RuntimeRowField.vue';
import RuntimeRowTableNested from './RuntimeRowTableNested.vue';

/**
 * 表格表单族运行时（自定 schema）：
 * - tableForm：可编辑表格行、增删行、行号与最小行数；
 * - tableFormPro：额外支持最大行数与行复制；
 * - nestedTableForm：主表行展开（el-table expand）内嵌嵌套子表（每行 nestedRows）；
 * - nestedSubTableForm：主表行以卡片呈现、直接内嵌嵌套子表；
 * - infiniteTableForm：编辑最后一行时自动追加新行（无限行）。
 */
const props = defineProps<{
  field: FormField;
  rows: Array<Record<string, unknown>>;
  disabled?: boolean;
  testid?: string;
}>();

const emit = defineEmits<{
  (event: 'update:rows', rows: Array<Record<string, unknown>>): void;
}>();

const tableTestId = computed(() => props.testid || `runtime-tableform-${props.field.name}`);
const columns = computed<SubFormField[]>(() => props.field.subFields ?? []);
const nestedColumns = computed<SubFormField[]>(() => props.field.nestedSubFields ?? []);
const rowConfig = computed(
  () => props.field.rowConfig ?? { minRows: 0, maxRows: null, showRowNumber: true, copyable: false },
);
const isInfinite = computed(() => props.field.type === 'infiniteTableForm');
const isPro = computed(() => props.field.type === 'tableFormPro');
const isNestedExpand = computed(() => props.field.type === 'nestedTableForm');
const isNestedCard = computed(() => props.field.type === 'nestedSubTableForm');
const hasNested = computed(() => nestedColumns.value.length > 0);
const showRowNumber = computed(() => rowConfig.value.showRowNumber !== false);
const minRows = computed(() => (isInfinite.value ? Math.max(1, rowConfig.value.minRows) : rowConfig.value.minRows));
const canAdd = computed(
  () => !props.disabled && (rowConfig.value.maxRows === null || props.rows.length < rowConfig.value.maxRows),
);
const canDelete = computed(() => !props.disabled && props.rows.length > minRows.value);
const canCopy = computed(
  () =>
    !props.disabled &&
    (rowConfig.value.copyable || isPro.value) &&
    (rowConfig.value.maxRows === null || props.rows.length < rowConfig.value.maxRows),
);

function blankRow(nested: boolean): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  for (const sub of columns.value) {
    if (sub.type === 'checkbox' || sub.type === 'multiSelect') row[sub.name] = [];
    else if (sub.type === 'switch') row[sub.name] = false;
    else row[sub.name] = undefined;
  }
  if (nested) {
    row.nestedRows = [];
  }
  return row;
}

function addRow(): void {
  if (!canAdd.value) return;
  emit('update:rows', [...props.rows, blankRow(hasNested.value)]);
}

function removeRow(index: number): void {
  if (!canDelete.value) return;
  emit(
    'update:rows',
    props.rows.filter((_, rowIndex) => rowIndex !== index),
  );
}

function copyRow(index: number): void {
  if (!canCopy.value) return;
  const source = props.rows[index] ?? {};
  const copy: Record<string, unknown> = { ...source };
  if (Array.isArray(source.nestedRows)) {
    copy.nestedRows = (source.nestedRows as Array<Record<string, unknown>>).map((row) => ({ ...row }));
  }
  emit('update:rows', [...props.rows.slice(0, index + 1), copy, ...props.rows.slice(index + 1)]);
}

function setCell(row: Record<string, unknown>, name: string, value: unknown): void {
  row[name] = value;
  // 保持行数组引用不变，避免 el-table 因 data 引用变化重置展开行
  emit('update:rows', props.rows);
}

function nestedRowsOf(row: Record<string, unknown>): Array<Record<string, unknown>> {
  const value = row.nestedRows;
  return Array.isArray(value) ? (value as Array<Record<string, unknown>>) : [];
}

function setNestedRows(row: Record<string, unknown>, rows: Array<Record<string, unknown>>): void {
  row.nestedRows = rows;
  emit('update:rows', props.rows);
}

function rowHasValue(row: Record<string, unknown>): boolean {
  for (const sub of columns.value) {
    const value = row[sub.name];
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value) && value.length === 0) continue;
    return true;
  }
  return false;
}

// 无限行：最后一行有值后自动追加一个空白行（空白行不触发追加，避免循环）
watch(
  () => props.rows,
  (rows) => {
    if (!isInfinite.value || props.disabled || rows.length === 0) return;
    if (rowHasValue(rows[rows.length - 1])) {
      emit('update:rows', [...rows, blankRow(false)]);
    }
  },
  { deep: true },
);
</script>

<template>
  <div v-if="isNestedCard" class="runtime-table-form runtime-table-form--cards" :data-testid="tableTestId">
    <div v-if="rows.length === 0" class="runtime-subform-empty" :data-testid="`${tableTestId}-empty`">暂未添加行</div>
    <div
      v-for="(row, rowIndex) in rows"
      :key="rowIndex"
      class="runtime-table-card"
      :data-testid="`${tableTestId}-row-${rowIndex}`"
    >
      <div class="runtime-table-card-head">
        <span v-if="showRowNumber" class="runtime-table-card-index">#{{ rowIndex + 1 }}</span>
        <el-button
          v-if="canCopy"
          size="small"
          link
          :data-testid="`${tableTestId}-copy-${rowIndex}`"
          @click="copyRow(rowIndex)"
        >
          复制行
        </el-button>
        <el-button
          size="small"
          link
          type="danger"
          :disabled="!canDelete"
          :data-testid="`${tableTestId}-remove-${rowIndex}`"
          @click="removeRow(rowIndex)"
        >
          删除行
        </el-button>
      </div>
      <div class="runtime-table-card-fields">
        <div v-for="sub in columns" :key="sub.name" class="runtime-table-card-cell">
          <label class="runtime-table-card-label">
            {{ sub.label }}<span v-if="sub.required" class="runtime-subform-required">*</span>
          </label>
          <RuntimeRowField
            :sub="sub"
            :model-value="row[sub.name]"
            :disabled="disabled"
            :testid="`${tableTestId}-${rowIndex}-${sub.name}`"
            @update:model-value="(value: unknown) => setCell(row, sub.name, value)"
          />
        </div>
      </div>
      <RuntimeRowTableNested
        v-if="hasNested"
        :columns="nestedColumns"
        :rows="nestedRowsOf(row)"
        :disabled="disabled"
        :testid="`${tableTestId}-nested-${rowIndex}`"
        @update:rows="(list: Array<Record<string, unknown>>) => setNestedRows(row, list)"
      />
    </div>
    <el-button size="small" :disabled="!canAdd" :data-testid="`${tableTestId}-add`" @click="addRow">添加行</el-button>
  </div>

  <div v-else class="runtime-table-form" :data-testid="tableTestId">
    <el-table :data="rows" border size="small" :data-testid="`${tableTestId}-table`">
      <el-table-column v-if="showRowNumber" type="index" label="#" width="50" />
      <el-table-column
        v-for="sub in columns"
        :key="sub.name"
        :label="`${sub.label}${sub.required ? ' *' : ''}`"
        min-width="140"
      >
        <template #default="{ row, $index }">
          <RuntimeRowField
            :sub="sub"
            :model-value="row[sub.name]"
            :disabled="disabled"
            :testid="`${tableTestId}-${$index}-${sub.name}`"
            @update:model-value="(value: unknown) => setCell(row, sub.name, value)"
          />
        </template>
      </el-table-column>
      <el-table-column label="操作" width="130">
        <template #default="{ $index }">
          <el-button
            v-if="canCopy"
            size="small"
            link
            :data-testid="`${tableTestId}-copy-${$index}`"
            @click="copyRow($index)"
          >
            复制
          </el-button>
          <el-button
            size="small"
            link
            type="danger"
            :disabled="!canDelete"
            :data-testid="`${tableTestId}-remove-${$index}`"
            @click="removeRow($index)"
          >
            删除
          </el-button>
        </template>
      </el-table-column>
    </el-table>
    <div v-if="isNestedExpand && hasNested" class="runtime-nested-list">
      <div v-for="(row, rowIndex) in rows" :key="rowIndex" class="runtime-nested-item">
        <RuntimeRowTableNested
          :columns="nestedColumns"
          :rows="nestedRowsOf(row)"
          :disabled="disabled"
          :testid="`${tableTestId}-nested-${rowIndex}`"
          @update:rows="(list: Array<Record<string, unknown>>) => setNestedRows(row, list)"
        />
      </div>
    </div>
    <div class="runtime-table-form-actions">
      <el-button size="small" :disabled="!canAdd" :data-testid="`${tableTestId}-add`" @click="addRow">添加行</el-button>
      <span v-if="isInfinite" class="runtime-table-form-tip">编辑最后一行将自动追加新行</span>
      <span v-if="rowConfig.maxRows !== null" class="runtime-table-form-tip">
        最多 {{ rowConfig.maxRows }} 行（当前 {{ rows.length }} 行）
      </span>
    </div>
  </div>
</template>

<style scoped>
.runtime-table-form {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.runtime-table-form-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.runtime-table-form-tip {
  font-size: 12px;
  color: var(--lc-text-muted);
}

.runtime-nested-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.runtime-nested-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.runtime-table-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius);
}

.runtime-table-card-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.runtime-table-card-index {
  font-size: 12px;
  color: var(--lc-text-muted);
  margin-right: auto;
}

.runtime-table-card-fields {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 12px;
}

.runtime-table-card-cell {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 140px;
  flex: 1 1 140px;
}

.runtime-table-card-label {
  font-size: 12px;
  color: var(--lc-text-muted);
}
</style>
