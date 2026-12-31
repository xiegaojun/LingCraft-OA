<script setup lang="ts">
import type { FormField, ViewFilter, ViewFilterOperator } from '@/types/api';
import { OPTION_FIELD_TYPES } from '../form/form-schema';
import { OPERATOR_LABELS, isListOperator, isValuelessOperator, operatorsForFieldType } from '../view/view-rules';

/**
 * 看板筛选条件编辑器（多条件 AND，与视图筛选共用 15 种运算符与字段类型白名单）：
 * 主图表配置与数据卡片各指标配置共用（testidPrefix 区分：chart-filter-* / card-filter-*）。
 * 变更通过 update:modelValue 回传新数组（不直接修改 prop），并触发 change 供父组件清理预览。
 */
const props = withDefaults(
  defineProps<{
    modelValue: ViewFilter[];
    fields: FormField[];
    testidPrefix?: string;
    emptyHint?: string;
  }>(),
  {
    testidPrefix: 'chart-filter',
    emptyHint: '未设置筛选条件，统计该表单全部未删除记录。',
  },
);

const emit = defineEmits<{
  (event: 'update:modelValue', value: ViewFilter[]): void;
  (event: 'change'): void;
}>();

function tid(name: string): string {
  return `${props.testidPrefix}-${name}`;
}

function emitFilters(next: ViewFilter[]): void {
  emit('update:modelValue', next);
  emit('change');
}

function filterFieldOf(filter: ViewFilter): FormField | undefined {
  return props.fields.find((field) => field.name === filter.field);
}

function filterOperators(filter: ViewFilter): ViewFilterOperator[] {
  return operatorsForFieldType(filterFieldOf(filter)?.type);
}

function resetFilterValue(filter: ViewFilter): unknown {
  if (isValuelessOperator(filter.operator)) {
    return null;
  }
  if (isListOperator(filter.operator)) {
    return [];
  }
  if (filter.operator === 'between') {
    return ['', ''];
  }
  return filterFieldOf(filter)?.type === 'switch' ? false : '';
}

function addFilter(): void {
  const field = props.fields[0];
  const operator = field ? operatorsForFieldType(field.type)[0] : 'eq';
  const base: ViewFilter = { field: field?.name ?? '', operator, value: '' };
  base.value = resetFilterValue(base);
  emitFilters([...props.modelValue, base]);
}

function removeFilter(index: number): void {
  emitFilters(props.modelValue.filter((_, current) => current !== index));
}

function onFilterFieldChange(index: number, filter: ViewFilter, fieldName: string): void {
  const field = props.fields.find((item) => item.name === fieldName);
  const operators = operatorsForFieldType(field?.type);
  const operator = operators.includes(filter.operator) ? filter.operator : (operators[0] ?? 'eq');
  const next: ViewFilter = { field: fieldName, operator, value: null };
  next.value = resetFilterValue(next);
  emitFilters(props.modelValue.map((item, current) => (current === index ? next : item)));
}

function onFilterOperatorChange(index: number, filter: ViewFilter, operator: ViewFilterOperator): void {
  const next: ViewFilter = { field: filter.field, operator, value: null };
  next.value = resetFilterValue(next);
  emitFilters(props.modelValue.map((item, current) => (current === index ? next : item)));
}

function filterScalarText(filter: ViewFilter): string {
  if (Array.isArray(filter.value)) {
    return '';
  }
  return filter.value === null || filter.value === undefined ? '' : String(filter.value);
}

function onFilterScalarInput(index: number, filter: ViewFilter, raw: string): void {
  const field = filterFieldOf(filter);
  const value: unknown = field?.type === 'switch' ? raw === 'true' : raw;
  emitFilters(props.modelValue.map((item, current) => (current === index ? { ...item, value } : item)));
}

function filterBetweenText(filter: ViewFilter, index: 0 | 1): string {
  if (!Array.isArray(filter.value)) {
    return '';
  }
  const item = (filter.value as unknown[])[index];
  return item === null || item === undefined ? '' : String(item);
}

function onFilterBetweenInput(index: number, filter: ViewFilter, part: 0 | 1, raw: string): void {
  const current = Array.isArray(filter.value) ? [...(filter.value as unknown[])] : ['', ''];
  current[part] = raw;
  emitFilters(props.modelValue.map((item, position) => (position === index ? { ...item, value: current } : item)));
}

function isOptionField(filter: ViewFilter): boolean {
  const type = filterFieldOf(filter)?.type;
  return type !== undefined && OPTION_FIELD_TYPES.includes(type);
}

function filterListValues(filter: ViewFilter): string[] {
  if (!Array.isArray(filter.value)) {
    return [];
  }
  return (filter.value as unknown[]).map((item) => (item === null || item === undefined ? '' : String(item)));
}

function onFilterListInput(index: number, values: string[]): void {
  emitFilters(props.modelValue.map((item, current) => (current === index ? { ...item, value: values } : item)));
}
</script>

<template>
  <div class="filter-editor" :data-testid="`${testidPrefix}-editor`">
    <div class="panel-section-head">
      <span class="panel-section-title">筛选条件（多条件 AND）</span>
      <el-button
        size="small"
        link
        type="primary"
        :disabled="fields.length === 0"
        :data-testid="tid('add')"
        @click="addFilter"
      >
        添加筛选
      </el-button>
    </div>
    <p v-if="modelValue.length === 0" class="panel-hint">{{ emptyHint }}</p>
    <div v-for="(filter, index) in modelValue" :key="index" class="filter-row" :data-testid="tid('row')">
      <div class="filter-row-head">
        <span class="filter-row-index">条件 {{ index + 1 }}</span>
        <el-button size="small" link type="danger" :data-testid="tid('remove')" @click="removeFilter(index)">
          移除
        </el-button>
      </div>
      <el-select
        :model-value="filter.field"
        size="small"
        class="panel-control"
        placeholder="筛选字段"
        :data-testid="tid('field')"
        @update:model-value="(value: string) => onFilterFieldChange(index, filter, value)"
      >
        <el-option
          v-for="field in fields"
          :key="field.name"
          :label="`${field.label}（${field.name}）`"
          :value="field.name"
        />
      </el-select>
      <el-select
        :model-value="filter.operator"
        size="small"
        class="panel-control"
        :data-testid="tid('operator')"
        @update:model-value="(value: ViewFilterOperator) => onFilterOperatorChange(index, filter, value)"
      >
        <el-option
          v-for="operator in filterOperators(filter)"
          :key="operator"
          :label="OPERATOR_LABELS[operator]"
          :value="operator"
        />
      </el-select>
      <span v-if="isValuelessOperator(filter.operator)" class="filter-no-value" :data-testid="tid('no-value')">
        无需填写
      </span>
      <template v-else-if="isListOperator(filter.operator)">
        <el-select
          :model-value="filterListValues(filter)"
          multiple
          filterable
          :allow-create="!isOptionField(filter)"
          default-first-option
          size="small"
          class="panel-control"
          placeholder="选择或输入后回车添加"
          :data-testid="tid('value-list')"
          @update:model-value="(value: string[]) => onFilterListInput(index, value)"
        >
          <el-option
            v-for="option in filterFieldOf(filter)?.options ?? []"
            :key="option.value"
            :label="option.label"
            :value="option.value"
          />
        </el-select>
      </template>
      <template v-else-if="filter.operator === 'between'">
        <div class="filter-between">
          <el-input
            :model-value="filterBetweenText(filter, 0)"
            size="small"
            placeholder="起始值"
            :data-testid="tid('value-start')"
            @update:model-value="(value: string) => onFilterBetweenInput(index, filter, 0, value)"
          />
          <el-input
            :model-value="filterBetweenText(filter, 1)"
            size="small"
            placeholder="结束值"
            :data-testid="tid('value-end')"
            @update:model-value="(value: string) => onFilterBetweenInput(index, filter, 1, value)"
          />
        </div>
      </template>
      <el-select
        v-else-if="filterFieldOf(filter)?.type === 'switch'"
        :model-value="filter.value === true ? 'true' : 'false'"
        size="small"
        class="panel-control"
        :data-testid="tid('value')"
        @update:model-value="(value: string) => onFilterScalarInput(index, filter, value)"
      >
        <el-option label="是" value="true" />
        <el-option label="否" value="false" />
      </el-select>
      <el-select
        v-else-if="isOptionField(filter)"
        :model-value="filterScalarText(filter)"
        size="small"
        class="panel-control"
        placeholder="选择筛选值"
        :data-testid="tid('value')"
        @update:model-value="(value: string) => onFilterScalarInput(index, filter, value)"
      >
        <el-option
          v-for="option in filterFieldOf(filter)?.options ?? []"
          :key="option.value"
          :label="option.label"
          :value="option.value"
        />
      </el-select>
      <el-input
        v-else
        :model-value="filterScalarText(filter)"
        size="small"
        placeholder="筛选值"
        :data-testid="tid('value')"
        @update:model-value="(value: string) => onFilterScalarInput(index, filter, value)"
      />
    </div>
  </div>
</template>

<style scoped>
.panel-hint {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--lc-text-muted);
}

.panel-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 10px 0 6px;
}

.panel-section-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--lc-text-3);
}

.panel-control {
  width: 100%;
}

.filter-row {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  margin-bottom: 8px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius);
  background: var(--lc-surface-sunken);
}

.filter-row-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.filter-row-index {
  font-size: 12px;
  color: var(--lc-text-muted);
}

.filter-no-value {
  font-size: 12px;
  color: var(--lc-text-muted);
}

.filter-between {
  display: flex;
  gap: 6px;
}
</style>
