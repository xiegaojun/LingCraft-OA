<script setup lang="ts">
import ListPickerDialog from './ListPickerDialog.vue';

/** 用户选择弹窗（userPicker 业务组件 / 用户管理部门负责人等复用）：单选或多选，仅传候选项列表 */
const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    options: Array<{ id: number; name: string; sub?: string }>;
    selectedIds?: number[];
    multiple?: boolean;
    title?: string;
    testid?: string;
  }>(),
  {
    selectedIds: () => [],
    multiple: false,
    title: '选择用户',
    testid: 'user-picker',
  },
);

const emit = defineEmits<{
  (e: 'update:modelValue', visible: boolean): void;
  (e: 'confirm', ids: number[]): void;
}>();
</script>

<template>
  <ListPickerDialog
    :model-value="props.modelValue"
    :title="props.title"
    :options="props.options"
    :selected-ids="props.selectedIds"
    :multiple="props.multiple"
    :testid="props.testid"
    empty-text="暂无可选用户"
    @update:model-value="emit('update:modelValue', $event)"
    @confirm="emit('confirm', $event)"
  />
</template>
