<script setup lang="ts">
import { computed, useAttrs } from 'vue';
import { useFormRuntimeContext } from './runtime-context';

/**
 * 级联选择运行时适配（#59）：规则类型仍为原生 `cascader`，ElCascader 不透传未知 attrs，
 * 以薄包装承载 data-testid 与事件（内部仍渲染 Element Plus 原生 el-cascader）。
 */
defineOptions({ name: 'RuntimeCascaderField', inheritAttrs: false });

const props = defineProps<{
  modelValue?: unknown;
  disabled?: boolean;
  formCreateInject?: { rule?: { field?: string } };
}>();

const emit = defineEmits<{
  (event: 'update:modelValue', value: unknown): void;
}>();

const attrs = useAttrs();
const ctx = useFormRuntimeContext();

const fieldName = computed(() => String(props.formCreateInject?.rule?.field ?? ''));
const testid = computed(() =>
  typeof attrs['data-testid'] === 'string' ? attrs['data-testid'] : `runtime-field-${fieldName.value}`,
);
const isDisabled = computed(() => props.disabled === true || ctx.state.readOnly === true);
const cascaderProps = computed<Record<string, unknown>>(() => {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(attrs)) {
    if (key === 'data-testid' || key === 'onChange' || key === 'onClick') continue;
    out[key] = value;
  }
  if (out.clearable === undefined) out.clearable = true;
  if (out.filterable === undefined) out.filterable = true;
  return out;
});

function handleInput(value: unknown): void {
  emit('update:modelValue', value);
  const handler = attrs.onChange;
  if (typeof handler === 'function') {
    (handler as (next: unknown) => void)(value);
  }
}

function handleClick(event: MouseEvent): void {
  const handler = attrs.onClick;
  if (typeof handler === 'function') {
    (handler as (ev: MouseEvent) => void)(event);
  }
}
</script>

<template>
  <div class="runtime-control-wrap" :data-testid="testid" @click="handleClick">
    <el-cascader
      v-bind="cascaderProps"
      :model-value="modelValue"
      :disabled="isDisabled"
      @update:model-value="handleInput"
    />
  </div>
</template>

<style scoped>
.runtime-control-wrap {
  width: 100%;
}

.runtime-control-wrap > :deep(.el-cascader) {
  width: 100%;
}
</style>
