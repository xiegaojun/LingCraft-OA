<script setup lang="ts">
import { computed, ref } from 'vue';
import DeptPickerDialog, { type DeptPickerTreeNode } from './DeptPickerDialog.vue';

/**
 * 全局部门选择触发器（票 #77 弹窗家族）：触发器 + 已选标签 → 点开全局部门树弹窗；
 * 流程设计器审批「指定组织」/ 抄送「指定组织」统一入口。modelValue 为部门 id 数组，
 * update:modelValue 与 change 在弹窗确定或标签单删时触发（载荷相同）。
 */
const props = withDefaults(
  defineProps<{
    modelValue?: number[];
    tree: DeptPickerTreeNode[];
    multiple?: boolean;
    placeholder?: string;
    dialogTitle?: string;
    disabled?: boolean;
    testid?: string;
  }>(),
  {
    modelValue: () => [],
    multiple: true,
    placeholder: '请选择部门',
    dialogTitle: '选择部门',
    disabled: false,
    testid: 'dept-picker-trigger',
  },
);

const emit = defineEmits<{
  (e: 'update:modelValue', value: number[]): void;
  (e: 'change', value: number[]): void;
}>();

const pickerVisible = ref(false);
const selectedIds = computed<number[]>(() =>
  props.modelValue.filter((id) => typeof id === 'number' && Number.isSafeInteger(id) && id > 0),
);
const nameById = computed(() => {
  const map = new Map<number, string>();
  const walk = (nodes: DeptPickerTreeNode[]): void => {
    for (const node of nodes) {
      map.set(node.id, node.name);
      walk(node.children ?? []);
    }
  };
  walk(props.tree);
  return map;
});
const selectedEntries = computed(() =>
  selectedIds.value.map((id) => ({ id, name: nameById.value.get(id) ?? `部门 #${id}` })),
);

function emitValue(value: number[]): void {
  emit('update:modelValue', value);
  emit('change', value);
}

function open(): void {
  if (props.disabled) return;
  pickerVisible.value = true;
}

function remove(id: number): void {
  if (props.disabled) return;
  emitValue(selectedIds.value.filter((item) => item !== id));
}

function handleConfirm(ids: number[]): void {
  emitValue([...ids]);
}
</script>

<template>
  <div
    class="dept-picker-trigger"
    :class="{ 'is-empty': selectedEntries.length === 0, 'is-disabled': disabled }"
    role="button"
    :tabindex="disabled ? -1 : 0"
    :aria-label="placeholder"
    :data-testid="testid"
    @click="open"
    @keydown.enter.prevent="open"
    @keydown.space.prevent="open"
  >
    <el-tag
      v-for="entry in selectedEntries"
      :key="entry.id"
      size="small"
      type="info"
      :closable="!disabled"
      :disable-transitions="true"
      class="picker-tag"
      :data-testid="`${testid}-tag-${entry.id}`"
      @close="remove(entry.id)"
    >
      {{ entry.name }}
    </el-tag>
    <span v-if="selectedEntries.length === 0" class="picker-placeholder">{{ placeholder }}</span>
  </div>
  <DeptPickerDialog
    v-model="pickerVisible"
    :title="dialogTitle"
    :tree="tree"
    :selected-ids="selectedIds"
    :multiple="multiple"
    :testid="`${testid}-picker`"
    @confirm="handleConfirm"
  />
</template>

<style scoped>
.dept-picker-trigger {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  width: 100%;
  min-height: 32px;
  padding: 3px 8px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-sm);
  background: var(--lc-surface);
  cursor: pointer;
  box-sizing: border-box;
}

.dept-picker-trigger:hover {
  border-color: var(--lc-signal);
}

.dept-picker-trigger.is-disabled {
  cursor: not-allowed;
  background: var(--lc-surface-sunken);
  border-color: var(--lc-border);
}

.dept-picker-trigger.is-disabled:hover {
  border-color: var(--lc-border);
}

.picker-tag {
  margin: 0;
}

.picker-placeholder {
  font-size: 13px;
  color: var(--lc-text-muted);
}
</style>
