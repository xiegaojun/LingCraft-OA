<script setup lang="ts">
import { computed } from 'vue';
import type { LinkageValueKind } from './field-control';

/**
 * 组件联动比较值编辑器（票 110）：按触发组件类型适配输入形态。
 * - scalar：文本 / 数值 / 布尔 / 选项 / 日期 / 日期时间 / 时间；
 * - list（属于 / 不属于）：多选可创建，输出数组值。
 */
interface SelectOption {
  label: string;
  value: string | number;
}

const props = withDefaults(
  defineProps<{
    kind: LinkageValueKind;
    mode?: 'scalar' | 'list';
    modelValue?: unknown;
    options?: SelectOption[];
    placeholder?: string;
    testid?: string;
  }>(),
  {
    mode: 'scalar',
    modelValue: undefined,
    options: () => [],
    placeholder: '',
    testid: undefined,
  },
);

const emit = defineEmits<{ (event: 'update:modelValue', value: unknown): void }>();

function scalarText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return String(value);
  return '';
}

function matchOptionValue(value: unknown): string | number | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const matched = props.options.find((option) => String(option.value) === String(value));
  return matched ? matched.value : value;
}

const stringValue = computed(() => scalarText(props.modelValue));

const numberValue = computed<number | undefined>(() => {
  const raw = props.modelValue;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string' && raw.trim() !== '' && Number.isFinite(Number(raw))) return Number(raw);
  return undefined;
});

const booleanValue = computed<boolean | undefined>(() => {
  const raw = props.modelValue;
  if (raw === true || raw === 'true' || raw === 1 || raw === '1') return true;
  if (raw === false || raw === 'false' || raw === 0 || raw === '0') return false;
  return undefined;
});

const optionValue = computed<string | number | undefined>(() => matchOptionValue(props.modelValue));

const scalarOptions = computed<SelectOption[]>(() => {
  const base = props.options.slice();
  const raw = props.modelValue;
  if (
    raw !== undefined &&
    raw !== null &&
    raw !== '' &&
    (typeof raw === 'string' || typeof raw === 'number') &&
    !base.some((option) => String(option.value) === String(raw))
  ) {
    base.push({ label: String(raw), value: raw });
  }
  return base;
});

const listValue = computed<Array<string | number>>(() => {
  const raw = props.modelValue;
  if (Array.isArray(raw)) {
    const values: Array<string | number> = [];
    for (const item of raw) {
      const matched = matchOptionValue(item);
      if (matched !== undefined) values.push(matched);
    }
    return values;
  }
  const single = matchOptionValue(raw);
  return single === undefined || raw === '' ? [] : [single];
});

const listOptions = computed<SelectOption[]>(() => {
  const base = props.options.slice();
  for (const value of listValue.value) {
    if (!base.some((option) => String(option.value) === String(value))) {
      base.push({ label: String(value), value });
    }
  }
  return base;
});

function emitValue(value: unknown): void {
  emit('update:modelValue', value);
}

function onNumberUpdate(value: number | undefined | null): void {
  emitValue(typeof value === 'number' && Number.isFinite(value) ? value : '');
}

function onTextUpdate(value: string): void {
  emitValue(value);
}

function onSelectUpdate(value: unknown): void {
  emitValue(value === null || value === undefined ? '' : value);
}

function onListUpdate(values: unknown): void {
  if (!Array.isArray(values)) {
    emitValue([]);
    return;
  }
  const next = values.map((item) => {
    if (props.kind === 'number') {
      const text = typeof item === 'number' ? String(item) : String(item ?? '');
      if (text.trim() !== '' && Number.isFinite(Number(text))) return Number(text);
    }
    return item;
  });
  emitValue(next);
}
</script>

<template>
  <el-select
    v-if="mode === 'list'"
    :model-value="listValue"
    size="small"
    multiple
    collapse-tags
    collapse-tags-tooltip
    filterable
    allow-create
    default-first-option
    class="lc-linkage-editor"
    :placeholder="placeholder || '输入后回车添加'"
    :data-testid="testid"
    @update:model-value="onListUpdate"
  >
    <el-option v-for="option in listOptions" :key="String(option.value)" :label="option.label" :value="option.value" />
  </el-select>
  <el-input-number
    v-else-if="kind === 'number'"
    :model-value="numberValue"
    size="small"
    :controls="false"
    class="lc-linkage-editor"
    :placeholder="placeholder || '数值'"
    :data-testid="testid"
    @update:model-value="onNumberUpdate"
  />
  <el-select
    v-else-if="kind === 'boolean'"
    :model-value="booleanValue"
    size="small"
    clearable
    class="lc-linkage-editor"
    :placeholder="placeholder || '选择布尔值'"
    :data-testid="testid"
    @update:model-value="onSelectUpdate"
  >
    <el-option label="是（true）" :value="true" />
    <el-option label="否（false）" :value="false" />
  </el-select>
  <el-select
    v-else-if="kind === 'option'"
    :model-value="optionValue"
    size="small"
    filterable
    allow-create
    default-first-option
    clearable
    class="lc-linkage-editor"
    :placeholder="placeholder || '选择比较值'"
    :data-testid="testid"
    @update:model-value="onSelectUpdate"
  >
    <el-option
      v-for="option in scalarOptions"
      :key="String(option.value)"
      :label="option.label"
      :value="option.value"
    />
  </el-select>
  <el-date-picker
    v-else-if="kind === 'date'"
    :model-value="stringValue"
    type="date"
    size="small"
    value-format="YYYY-MM-DD"
    format="YYYY-MM-DD"
    class="lc-linkage-editor"
    :placeholder="placeholder || '选择日期'"
    :data-testid="testid"
    @update:model-value="onSelectUpdate"
  />
  <el-date-picker
    v-else-if="kind === 'datetime'"
    :model-value="stringValue"
    type="datetime"
    size="small"
    value-format="YYYY-MM-DD HH:mm:ss"
    format="YYYY-MM-DD HH:mm:ss"
    class="lc-linkage-editor"
    :placeholder="placeholder || '选择日期时间'"
    :data-testid="testid"
    @update:model-value="onSelectUpdate"
  />
  <el-time-picker
    v-else-if="kind === 'time'"
    :model-value="stringValue"
    size="small"
    value-format="HH:mm:ss"
    format="HH:mm:ss"
    class="lc-linkage-editor"
    :placeholder="placeholder || '选择时间'"
    :data-testid="testid"
    @update:model-value="onSelectUpdate"
  />
  <el-input
    v-else
    :model-value="stringValue"
    size="small"
    class="lc-linkage-editor"
    :placeholder="placeholder || '比较值'"
    :data-testid="testid"
    @update:model-value="onTextUpdate"
  />
</template>

<style scoped>
.lc-linkage-editor {
  width: 100%;
  min-width: 0;
}
</style>
