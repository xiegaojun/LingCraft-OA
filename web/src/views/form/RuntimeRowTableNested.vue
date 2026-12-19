<script setup lang="ts">
import type { SubFormField } from '@/types/api';
import RuntimeRowField from './RuntimeRowField.vue';

/** 嵌套子表行编辑（nestedTableForm / nestedSubTableForm 每行的 nestedRows） */
const props = defineProps<{
  columns: SubFormField[];
  rows: Array<Record<string, unknown>>;
  disabled?: boolean;
  testid?: string;
}>();

const emit = defineEmits<{
  (event: 'update:rows', rows: Array<Record<string, unknown>>): void;
}>();

function blankRow(): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  for (const sub of props.columns) {
    if (sub.type === 'checkbox' || sub.type === 'multiSelect') row[sub.name] = [];
    else if (sub.type === 'switch') row[sub.name] = false;
    else row[sub.name] = undefined;
  }
  return row;
}

function addRow(): void {
  if (props.disabled) return;
  emit('update:rows', [...props.rows, blankRow()]);
}

function removeRow(index: number): void {
  if (props.disabled) return;
  emit(
    'update:rows',
    props.rows.filter((_, rowIndex) => rowIndex !== index),
  );
}

function setCell(row: Record<string, unknown>, name: string, value: unknown): void {
  row[name] = value;
  emit('update:rows', [...props.rows]);
}
</script>

<template>
  <div class="runtime-nested-table" :data-testid="testid">
    <div class="runtime-nested-title">嵌套子表</div>
    <div v-if="rows.length === 0" class="runtime-subform-empty" :data-testid="`${testid}-empty`">暂无嵌套行</div>
    <div
      v-for="(nestedRow, nestedIndex) in rows"
      :key="nestedIndex"
      class="runtime-nested-row"
      :data-testid="`${testid}-row-${nestedIndex}`"
    >
      <div v-for="nsub in columns" :key="nsub.name" class="runtime-nested-cell">
        <label class="runtime-nested-label">
          {{ nsub.label }}<span v-if="nsub.required" class="runtime-subform-required">*</span>
        </label>
        <RuntimeRowField
          :sub="nsub"
          :model-value="nestedRow[nsub.name]"
          :disabled="disabled"
          :testid="`${testid}-${nestedIndex}-${nsub.name}`"
          @update:model-value="(value: unknown) => setCell(nestedRow, nsub.name, value)"
        />
      </div>
      <el-button
        size="small"
        link
        type="danger"
        :disabled="disabled"
        :data-testid="`${testid}-remove-${nestedIndex}`"
        @click="removeRow(nestedIndex)"
      >
        删除
      </el-button>
    </div>
    <el-button size="small" :disabled="disabled" :data-testid="`${testid}-add`" @click="addRow">添加嵌套行</el-button>
  </div>
</template>

<style scoped>
.runtime-nested-table {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 6px;
  border: 1px dashed var(--lc-border);
  border-radius: var(--lc-radius);
}

.runtime-nested-title {
  font-size: 12px;
  color: var(--lc-text-muted);
}

.runtime-nested-row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 8px 10px;
  padding: 6px 0;
  border-bottom: 1px dashed var(--lc-border);
}

.runtime-nested-cell {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 130px;
  flex: 1 1 130px;
}

.runtime-nested-label {
  font-size: 12px;
  color: var(--lc-text-muted);
}
</style>
