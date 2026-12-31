<script setup lang="ts">
import type { SubFormField } from '@/types/api';

/**
 * 表格表单单元格控件：按子字段元数据渲染单个编辑控件（与子表单子字段类型集合一致）。
 */
const props = defineProps<{
  sub: SubFormField;
  modelValue?: unknown;
  disabled?: boolean;
  testid?: string;
}>();

const emit = defineEmits<{
  (event: 'update:modelValue', value: unknown): void;
}>();

function update(value: unknown): void {
  emit('update:modelValue', value);
}

void props;
</script>

<template>
  <el-input
    v-if="sub.type === 'input'"
    :model-value="(modelValue as string) ?? ''"
    size="small"
    :disabled="disabled"
    clearable
    :data-testid="testid"
    @update:model-value="update"
  />
  <el-input
    v-else-if="sub.type === 'textarea'"
    :model-value="(modelValue as string) ?? ''"
    type="textarea"
    :rows="2"
    size="small"
    :disabled="disabled"
    :data-testid="testid"
    @update:model-value="update"
  />
  <el-input-number
    v-else-if="sub.type === 'number'"
    :model-value="(modelValue as number | undefined) ?? undefined"
    size="small"
    controls-position="right"
    :disabled="disabled"
    :data-testid="testid"
    @update:model-value="update"
  />
  <el-date-picker
    v-else-if="sub.type === 'date'"
    :model-value="(modelValue as string | null) ?? null"
    type="date"
    size="small"
    value-format="YYYY-MM-DD"
    :disabled="disabled"
    :data-testid="testid"
    @update:model-value="update"
  />
  <el-date-picker
    v-else-if="sub.type === 'datetime'"
    :model-value="(modelValue as string | null) ?? null"
    type="datetime"
    size="small"
    format="YYYY-MM-DD HH:mm:ss"
    value-format="YYYY-MM-DD HH:mm:ss"
    :disabled="disabled"
    :data-testid="testid"
    @update:model-value="update"
  />
  <el-radio-group
    v-else-if="sub.type === 'radio'"
    :model-value="(modelValue as string) ?? ''"
    size="small"
    :disabled="disabled"
    :data-testid="testid"
    @update:model-value="update"
  >
    <el-radio v-for="option in sub.options" :key="option.value" :value="option.value">
      {{ option.label }}
    </el-radio>
  </el-radio-group>
  <el-checkbox-group
    v-else-if="sub.type === 'checkbox'"
    :model-value="(modelValue as string[]) ?? []"
    size="small"
    :disabled="disabled"
    :data-testid="testid"
    @update:model-value="update"
  >
    <el-checkbox v-for="option in sub.options" :key="option.value" :value="option.value">
      {{ option.label }}
    </el-checkbox>
  </el-checkbox-group>
  <el-select
    v-else-if="sub.type === 'select'"
    :model-value="(modelValue as string) ?? ''"
    size="small"
    clearable
    :disabled="disabled"
    :data-testid="testid"
    @update:model-value="update"
  >
    <el-option v-for="option in sub.options" :key="option.value" :label="option.label" :value="option.value" />
  </el-select>
  <el-select
    v-else-if="sub.type === 'multiSelect'"
    :model-value="(modelValue as string[]) ?? []"
    size="small"
    multiple
    clearable
    :disabled="disabled"
    :data-testid="testid"
    @update:model-value="update"
  >
    <el-option v-for="option in sub.options" :key="option.value" :label="option.label" :value="option.value" />
  </el-select>
  <el-switch
    v-else-if="sub.type === 'switch'"
    :model-value="Boolean(modelValue)"
    size="small"
    :disabled="disabled"
    :data-testid="testid"
    @update:model-value="update"
  />
</template>
