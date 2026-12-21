<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import ListPagination from '@/components/ListPagination.vue';
import { DEFAULT_LIST_PAGE_SIZE } from '@/composables/usePagedList';
import type { FormField } from '@/types/api';

/**
 * 弹窗选择运行时（fcDataSelect）：触发器显示已选显示键；点击打开弹窗，支持选项搜索、分页（默认每页 10 条）与单选/多选。
 * 值为选项值（单选 String | null）或多选选项值数组；选项来自字段 options（值键=value，显示键=label）。
 */
const props = defineProps<{
  field: FormField;
  modelValue?: string | string[] | null;
  disabled?: boolean;
  testid?: string;
}>();

const emit = defineEmits<{
  (event: 'update:modelValue', value: string | string[] | null): void;
}>();

const visible = ref(false);
const keyword = ref('');
const draftSingle = ref('');
const draftMulti = ref<string[]>([]);
const page = ref(1);
const pageSize = ref<number>(DEFAULT_LIST_PAGE_SIZE);

const multiple = computed(() => props.field.multiple === true);

const selectedValues = computed<string[]>(() => {
  const value = props.modelValue;
  if (Array.isArray(value)) return value.map((item) => String(item));
  if (typeof value === 'string' && value !== '') return [value];
  return [];
});

const selectedLabels = computed(() =>
  selectedValues.value
    .map((value) => props.field.options.find((option) => option.value === value)?.label ?? value)
    .join('、'),
);

const filteredOptions = computed(() => {
  const word = keyword.value.trim().toLowerCase();
  if (!word) return props.field.options;
  return props.field.options.filter(
    (option) => option.label.toLowerCase().includes(word) || option.value.toLowerCase().includes(word),
  );
});

const pagedOptions = computed(() => {
  const start = (page.value - 1) * pageSize.value;
  return filteredOptions.value.slice(start, start + pageSize.value);
});

watch(keyword, () => {
  page.value = 1;
});

function handlePageChange(nextPage: number): void {
  page.value = nextPage;
}

function handlePageSizeChange(nextSize: number): void {
  pageSize.value = nextSize;
  page.value = 1;
}

function openDialog(): void {
  if (props.disabled) return;
  keyword.value = '';
  page.value = 1;
  pageSize.value = DEFAULT_LIST_PAGE_SIZE;
  draftSingle.value = typeof props.modelValue === 'string' ? props.modelValue : '';
  draftMulti.value = Array.isArray(props.modelValue) ? props.modelValue.map((item) => String(item)) : [];
  visible.value = true;
}

function optionChecked(value: string): boolean {
  return multiple.value ? draftMulti.value.includes(value) : draftSingle.value === value;
}

function toggleOption(value: string): void {
  if (multiple.value) {
    draftMulti.value = draftMulti.value.includes(value)
      ? draftMulti.value.filter((item) => item !== value)
      : [...draftMulti.value, value];
  } else {
    draftSingle.value = value;
  }
}

function confirmSelection(): void {
  if (multiple.value) {
    emit('update:modelValue', [...draftMulti.value]);
  } else {
    emit('update:modelValue', draftSingle.value || null);
  }
  visible.value = false;
}

function clearSelection(): void {
  if (props.disabled) return;
  emit('update:modelValue', multiple.value ? [] : null);
}
</script>

<template>
  <div class="runtime-data-select" :data-testid="testid">
    <div
      class="runtime-picker-trigger"
      :class="{ 'is-empty': !selectedLabels, 'is-disabled': disabled }"
      :data-testid="`${testid}-trigger`"
      @click="openDialog"
    >
      <span class="runtime-picker-text">{{ selectedLabels || field.placeholder || `请选择${field.label}` }}</span>
      <el-button
        v-if="selectedLabels && !disabled"
        size="small"
        link
        type="danger"
        :data-testid="`${testid}-clear`"
        @click.stop="clearSelection"
      >
        清除
      </el-button>
    </div>
    <el-dialog v-model="visible" :title="`选择${field.label}`" width="520px" append-to-body>
      <div class="runtime-data-select-body" :data-testid="`${testid}-dialog`">
        <el-input v-model="keyword" clearable placeholder="输入关键字搜索" :data-testid="`${testid}-search`" />
        <div class="runtime-data-select-options" role="listbox">
          <div v-if="filteredOptions.length === 0" class="runtime-data-select-empty" :data-testid="`${testid}-empty`">
            无匹配选项
          </div>
          <div
            v-for="option in pagedOptions"
            :key="option.value"
            class="runtime-data-select-option"
            :class="{ 'is-active': optionChecked(option.value) }"
            :data-testid="`${testid}-option-${option.value}`"
            @click="toggleOption(option.value)"
          >
            <el-checkbox v-if="multiple" :model-value="optionChecked(option.value)" />
            <el-radio v-else :model-value="draftSingle" :value="option.value">{{ '' }}</el-radio>
            <span class="runtime-data-select-label">{{ option.label }}</span>
          </div>
        </div>
        <div v-if="filteredOptions.length > 0" class="runtime-data-select-pagination">
          <ListPagination
            :page="page"
            :page-size="pageSize"
            :total="filteredOptions.length"
            :testid="testid ?? 'data-select'"
            @page-change="handlePageChange"
            @size-change="handlePageSizeChange"
          />
        </div>
      </div>
      <template #footer>
        <el-button size="small" :data-testid="`${testid}-cancel`" @click="visible = false">取消</el-button>
        <el-button size="small" type="primary" :data-testid="`${testid}-confirm`" @click="confirmSelection">
          确定
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.runtime-data-select {
  width: 100%;
}

.runtime-data-select-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.runtime-data-select-options {
  max-height: 260px;
  overflow-y: auto;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius);
}

.runtime-data-select-option {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  cursor: pointer;
  border-bottom: 1px solid var(--lc-border);
}

.runtime-data-select-option:last-child {
  border-bottom: none;
}

.runtime-data-select-option.is-active {
  background: var(--lc-bg-subtle, transparent);
  color: var(--lc-primary);
}

.runtime-data-select-empty {
  padding: 14px;
  text-align: center;
  color: var(--lc-text-muted);
  font-size: 12px;
}

.runtime-data-select-pagination {
  display: flex;
  justify-content: flex-end;
}
</style>
