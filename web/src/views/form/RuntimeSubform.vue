<script setup lang="ts">
import type { FormField, SubFormField } from '@/types/api';

/**
 * 子表单运行时编辑器（ADR-0008）：列表展示、可新增/编辑/删除行；按子字段元数据渲染控件（不可嵌套子表单）。
 * rows 为表单 values[field.name] 的响应式数组引用，新增/删除行直接修改该数组。
 */
const props = defineProps<{
  field: FormField;
  rows: Array<Record<string, unknown>>;
}>();

const emit = defineEmits<{
  (event: 'update:rows', rows: Array<Record<string, unknown>>): void;
}>();

function subFields(): SubFormField[] {
  return props.field.subFields ?? [];
}

function addRow(): void {
  const row: Record<string, unknown> = {};
  for (const sub of subFields()) {
    if (sub.type === 'checkbox' || sub.type === 'multiSelect') {
      row[sub.name] = [];
    } else if (sub.type === 'switch') {
      row[sub.name] = false;
    } else {
      row[sub.name] = undefined;
    }
  }
  emit('update:rows', [...props.rows, row]);
}

function removeRow(index: number): void {
  emit(
    'update:rows',
    props.rows.filter((_, rowIndex) => rowIndex !== index),
  );
}
</script>

<template>
  <div class="runtime-subform" :data-field="field.name" :data-testid="`runtime-subform-${field.name}`">
    <div v-if="rows.length === 0" class="runtime-subform-empty" :data-testid="`runtime-subform-empty-${field.name}`">
      暂未添加行
    </div>
    <div
      v-for="(row, rowIndex) in rows"
      :key="rowIndex"
      class="runtime-subform-row"
      :data-testid="`runtime-subform-row-${field.name}-${rowIndex}`"
    >
      <div class="runtime-subform-fields">
        <div v-for="sub in subFields()" :key="sub.name" class="runtime-subform-cell">
          <label class="runtime-subform-label">
            {{ sub.label }}<span v-if="sub.required" class="runtime-subform-required">*</span>
          </label>
          <el-input
            v-if="sub.type === 'input'"
            v-model="row[sub.name] as string"
            clearable
            :data-testid="`runtime-subform-${field.name}-${rowIndex}-${sub.name}`"
          />
          <el-input
            v-else-if="sub.type === 'textarea'"
            v-model="row[sub.name] as string"
            type="textarea"
            :rows="2"
            :data-testid="`runtime-subform-${field.name}-${rowIndex}-${sub.name}`"
          />
          <el-input-number
            v-else-if="sub.type === 'number'"
            v-model="row[sub.name] as number | undefined"
            controls-position="right"
            :data-testid="`runtime-subform-${field.name}-${rowIndex}-${sub.name}`"
          />
          <el-date-picker
            v-else-if="sub.type === 'date'"
            v-model="row[sub.name] as string | null"
            type="date"
            value-format="YYYY-MM-DD"
            :data-testid="`runtime-subform-${field.name}-${rowIndex}-${sub.name}`"
          />
          <el-date-picker
            v-else-if="sub.type === 'datetime'"
            v-model="row[sub.name] as string | null"
            type="datetime"
            format="YYYY-MM-DD HH:mm:ss"
            value-format="YYYY-MM-DD HH:mm:ss"
            :data-testid="`runtime-subform-${field.name}-${rowIndex}-${sub.name}`"
          />
          <el-radio-group
            v-else-if="sub.type === 'radio'"
            v-model="row[sub.name] as string"
            :data-testid="`runtime-subform-${field.name}-${rowIndex}-${sub.name}`"
          >
            <el-radio v-for="option in sub.options" :key="option.value" :value="option.value">
              {{ option.label }}
            </el-radio>
          </el-radio-group>
          <el-checkbox-group
            v-else-if="sub.type === 'checkbox'"
            v-model="row[sub.name] as string[]"
            :data-testid="`runtime-subform-${field.name}-${rowIndex}-${sub.name}`"
          >
            <el-checkbox v-for="option in sub.options" :key="option.value" :value="option.value">
              {{ option.label }}
            </el-checkbox>
          </el-checkbox-group>
          <el-select
            v-else-if="sub.type === 'select'"
            v-model="row[sub.name] as string"
            clearable
            :data-testid="`runtime-subform-${field.name}-${rowIndex}-${sub.name}`"
          >
            <el-option v-for="option in sub.options" :key="option.value" :label="option.label" :value="option.value" />
          </el-select>
          <el-select
            v-else-if="sub.type === 'multiSelect'"
            v-model="row[sub.name] as string[]"
            multiple
            clearable
            :data-testid="`runtime-subform-${field.name}-${rowIndex}-${sub.name}`"
          >
            <el-option v-for="option in sub.options" :key="option.value" :label="option.label" :value="option.value" />
          </el-select>
          <el-switch
            v-else-if="sub.type === 'switch'"
            v-model="row[sub.name] as boolean"
            :data-testid="`runtime-subform-${field.name}-${rowIndex}-${sub.name}`"
          />
        </div>
      </div>
      <el-button
        size="small"
        link
        type="danger"
        class="runtime-subform-remove"
        :data-testid="`runtime-subform-remove-${field.name}-${rowIndex}`"
        @click="removeRow(rowIndex)"
      >
        删除行
      </el-button>
    </div>
    <el-button size="small" :data-testid="`runtime-subform-add-${field.name}`" @click="addRow">添加行</el-button>
  </div>
</template>

<style scoped>
.runtime-subform {
  width: 100%;
}

.runtime-subform-empty {
  margin-bottom: 6px;
  font-size: 12px;
  color: var(--lc-text-muted);
}

.runtime-subform-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 0;
  border-bottom: 1px dashed var(--lc-border);
}

.runtime-subform-fields {
  flex: 1;
  display: flex;
  flex-wrap: wrap;
  gap: 8px 12px;
}

.runtime-subform-cell {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 150px;
  flex: 1 1 150px;
}

.runtime-subform-label {
  font-size: 12px;
  color: var(--lc-text-muted);
}

.runtime-subform-required {
  margin-left: 2px;
  color: var(--lc-danger);
}

.runtime-subform-remove {
  flex: none;
  margin-top: 18px;
}
</style>
