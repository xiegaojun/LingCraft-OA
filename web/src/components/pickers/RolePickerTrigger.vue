<script setup lang="ts">
import { computed, ref } from 'vue';
import RolePickerDialog, { type RolePickerOption } from './RolePickerDialog.vue';

/**
 * 全局角色选择触发器（票 #77）：「触发器 + 已选标签 → 点开全局角色弹窗」，
 * 流程设计器审批指定角色 / 抄送指定角色入口复用；modelValue 为角色 id 数组，
 * update:modelValue 与 change 在弹窗确定或标签单删时触发（载荷相同）。
 */
const props = withDefaults(
  defineProps<{
    modelValue?: number[];
    options: RolePickerOption[];
    multiple?: boolean;
    placeholder?: string;
    dialogTitle?: string;
    disabled?: boolean;
    testid?: string;
  }>(),
  {
    modelValue: () => [],
    multiple: true,
    placeholder: '请选择角色',
    dialogTitle: '选择角色',
    disabled: false,
    testid: 'role-picker-trigger',
  },
);

const emit = defineEmits<{
  (e: 'update:modelValue', value: number[]): void;
  (e: 'change', value: number[]): void;
}>();

const pickerVisible = ref(false);
const optionById = computed(() => new Map(props.options.map((option) => [option.id, option])));
const selectedEntries = computed(() =>
  props.modelValue
    .map((id) => optionById.value.get(id))
    .filter((option): option is RolePickerOption => Boolean(option))
    .map((option) => ({ id: option.id, name: option.name })),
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
  emitValue(props.modelValue.filter((item) => item !== id));
}

function handleConfirm(ids: number[]): void {
  emitValue([...ids]);
}
</script>

<template>
  <div
    class="role-picker-trigger"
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
  <RolePickerDialog
    v-model="pickerVisible"
    :title="dialogTitle"
    :options="options"
    :selected-ids="modelValue"
    :multiple="multiple"
    :testid="`${testid}-picker`"
    @confirm="handleConfirm"
  />
</template>

<style scoped>
.role-picker-trigger {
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

.role-picker-trigger:hover {
  border-color: var(--lc-signal);
}

.role-picker-trigger.is-disabled {
  cursor: not-allowed;
  background: var(--lc-surface-sunken);
  border-color: var(--lc-border);
}

.role-picker-trigger.is-disabled:hover {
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
