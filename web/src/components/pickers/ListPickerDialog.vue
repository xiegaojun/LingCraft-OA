<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import ListPagination from '@/components/ListPagination.vue';
import { DEFAULT_LIST_PAGE_SIZE } from '@/composables/usePagedList';

/**
 * 通用弹窗列表选择器：单选/多选 + 关键字过滤 + 分页（默认每页 10 条；用户选择器 / 角色选择器复用）。
 * 事件：confirm(ids) 返回选中的 id 数组（单选时最多一个）；取消不触发 confirm。
 */
interface PickerListOption {
  id: number;
  name: string;
  sub?: string;
}

const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    title: string;
    options: PickerListOption[];
    selectedIds?: number[];
    multiple?: boolean;
    /** data-testid 前缀：选项为 `<prefix>-option-<id>`，确认按钮为 `<prefix>-confirm` */
    testid?: string;
    emptyText?: string;
  }>(),
  {
    selectedIds: () => [],
    multiple: false,
    testid: 'picker',
    emptyText: '暂无可选项',
  },
);

const emit = defineEmits<{
  (e: 'update:modelValue', visible: boolean): void;
  (e: 'confirm', ids: number[]): void;
}>();

const keyword = ref('');
const selected = ref<number[]>([]);
const page = ref(1);
const pageSize = ref<number>(DEFAULT_LIST_PAGE_SIZE);

watch(
  () => props.modelValue,
  (visible) => {
    if (visible) {
      keyword.value = '';
      selected.value = [...props.selectedIds];
      page.value = 1;
      pageSize.value = DEFAULT_LIST_PAGE_SIZE;
    }
  },
);

watch(keyword, () => {
  page.value = 1;
});

const filtered = computed(() => {
  const text = keyword.value.trim().toLowerCase();
  if (!text) {
    return props.options;
  }
  return props.options.filter(
    (option) => option.name.toLowerCase().includes(text) || (option.sub ?? '').toLowerCase().includes(text),
  );
});

const pagedOptions = computed(() => {
  const start = (page.value - 1) * pageSize.value;
  return filtered.value.slice(start, start + pageSize.value);
});

function handlePageChange(nextPage: number): void {
  page.value = nextPage;
}

function handlePageSizeChange(nextSize: number): void {
  pageSize.value = nextSize;
  page.value = 1;
}

function isSelected(id: number): boolean {
  return selected.value.includes(id);
}

function toggle(id: number): void {
  if (props.multiple) {
    selected.value = isSelected(id) ? selected.value.filter((item) => item !== id) : [...selected.value, id];
  } else {
    selected.value = [id];
  }
}

function close(): void {
  emit('update:modelValue', false);
}

function confirm(): void {
  emit('confirm', [...selected.value]);
  emit('update:modelValue', false);
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    :title="title"
    width="520px"
    :close-on-click-modal="false"
    append-to-body
    destroy-on-close
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="picker-dialog-body" :data-testid="`${testid}-dialog`">
      <el-input
        v-model="keyword"
        class="picker-search"
        placeholder="输入名称搜索"
        clearable
        size="small"
        autocomplete="off"
        :data-testid="`${testid}-search`"
      />
      <div class="picker-list">
        <div
          v-for="option in pagedOptions"
          :key="option.id"
          class="picker-option"
          :class="{ 'is-selected': isSelected(option.id) }"
          :data-testid="`${testid}-option-${option.id}`"
          @click="toggle(option.id)"
        >
          <el-checkbox
            v-if="multiple"
            :model-value="isSelected(option.id)"
            class="picker-checkbox"
            @click.stop
            @change="toggle(option.id)"
          />
          <el-radio
            v-else
            :model-value="selected[0] ?? null"
            :value="option.id"
            class="picker-radio"
            @click.stop="toggle(option.id)"
          />
          <span class="picker-option-name">{{ option.name }}</span>
          <span v-if="option.sub" class="picker-option-sub">{{ option.sub }}</span>
        </div>
        <div v-if="filtered.length === 0" class="picker-empty" :data-testid="`${testid}-empty`">
          {{ emptyText }}
        </div>
      </div>
      <div v-if="filtered.length > 0" class="picker-pagination">
        <ListPagination
          :page="page"
          :page-size="pageSize"
          :total="filtered.length"
          :testid="testid"
          @page-change="handlePageChange"
          @size-change="handlePageSizeChange"
        />
      </div>
    </div>
    <template #footer>
      <el-button size="small" :data-testid="`${testid}-cancel`" @click="close">取消</el-button>
      <el-button size="small" type="primary" :data-testid="`${testid}-confirm`" @click="confirm">确定</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.picker-dialog-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.picker-search {
  width: 100%;
}

.picker-list {
  max-height: 320px;
  min-height: 120px;
  overflow: auto;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-lg);
  background: var(--lc-surface);
}

.picker-option {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  font-size: 13px;
  color: var(--lc-text-2);
  cursor: pointer;
  border-bottom: 1px solid var(--lc-border);
}

.picker-option:last-child {
  border-bottom: none;
}

.picker-option:hover {
  background: var(--lc-hover-overlay);
}

.picker-option.is-selected {
  color: var(--lc-text);
  background: var(--lc-signal-soft);
}

.picker-option-name {
  font-weight: 500;
  color: var(--lc-text);
}

.picker-option-sub {
  font-size: 12px;
  color: var(--lc-text-muted);
}

.picker-empty {
  padding: 24px 8px;
  text-align: center;
  font-size: 12px;
  color: var(--lc-text-muted);
}

.picker-pagination {
  display: flex;
  justify-content: flex-end;
}
</style>
