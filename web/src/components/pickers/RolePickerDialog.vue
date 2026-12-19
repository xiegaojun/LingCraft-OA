<script setup lang="ts">
import ListPickerDialog from './ListPickerDialog.vue';

/** 角色选择弹窗（rolePicker 业务组件 / 用户管理分配角色复用）：固定多选 */
const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    options: Array<{ id: number; name: string; sub?: string }>;
    selectedIds?: number[];
    title?: string;
    testid?: string;
  }>(),
  {
    selectedIds: () => [],
    title: '选择角色',
    testid: 'role-picker',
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
    :multiple="true"
    :testid="props.testid"
    empty-text="暂无可选角色"
    @update:model-value="emit('update:modelValue', $event)"
    @confirm="emit('confirm', $event)"
  />
</template>
