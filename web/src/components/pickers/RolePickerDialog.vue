<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { UserFilled } from '@element-plus/icons-vue';
import ListPagination from '@/components/ListPagination.vue';
import { DEFAULT_LIST_PAGE_SIZE } from '@/composables/usePagedList';
import PickerShell from './PickerShell.vue';

/**
 * 全局角色选择弹窗（票 #77 共壳升级，外观对齐 picker.html 角色模式）：
 * 默认多选，可经 multiple 配置单选；工具栏「多选」开关运行时切换（切单选保留首个已选项），
 * 多选时支持「全选本页」；内容区为角色行（勾选/图标/名称+编码/说明/成员数），本地过滤 + 分页（默认 10 条/页）。
 * confirm 载荷为有序角色 id 数组（单选时最多一个）；取消不触发 confirm。
 */
export interface RolePickerOption {
  id: number;
  name: string;
  /** 副标题/说明（兼容旧 sub 字段） */
  sub?: string;
  /** 权限编码（可选，展示于名称旁） */
  code?: string;
  /** 角色备注（说明列） */
  remark?: string | null;
  /** 引用该角色的用户数（成员数列） */
  userCount?: number;
}

const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    options: RolePickerOption[];
    selectedIds?: number[];
    /** 默认多选（票 #77：角色支持单/多选配置） */
    multiple?: boolean;
    title?: string;
    testid?: string;
    confirmLoading?: boolean;
  }>(),
  {
    selectedIds: () => [],
    multiple: true,
    title: '选择角色',
    testid: 'role-picker',
    confirmLoading: false,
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
const innerMultiple = ref(props.multiple);
const feedbackOverride = ref<string | null>(null);

const optionById = computed(() => new Map(props.options.map((option) => [option.id, option])));
const selectedItems = computed(() =>
  selected.value
    .map((id) => optionById.value.get(id))
    .filter((option): option is RolePickerOption => Boolean(option))
    .map((option) => ({ id: option.id, name: option.name })),
);
const feedbackText = computed(
  () => feedbackOverride.value ?? `已选 ${selected.value.length} 个 · 跨页勾选状态自动保留`,
);

watch(
  () => props.modelValue,
  (visible) => {
    if (visible) {
      keyword.value = '';
      selected.value = [...props.selectedIds];
      page.value = 1;
      pageSize.value = DEFAULT_LIST_PAGE_SIZE;
      innerMultiple.value = props.multiple;
      feedbackOverride.value = null;
    }
  },
);

const filtered = computed(() => {
  const text = keyword.value.trim().toLowerCase();
  if (!text) return props.options;
  return props.options.filter((option) =>
    [option.name, option.sub ?? '', option.code ?? '', option.remark ?? ''].some((field) =>
      field.toLowerCase().includes(text),
    ),
  );
});

const pagedOptions = computed(() => {
  const start = (page.value - 1) * pageSize.value;
  return filtered.value.slice(start, start + pageSize.value);
});

function descriptionOf(option: RolePickerOption): string {
  return option.remark ?? option.sub ?? '';
}

function isSelected(id: number): boolean {
  return selected.value.includes(id);
}

function toggle(id: number): void {
  if (innerMultiple.value) {
    selected.value = isSelected(id) ? selected.value.filter((item) => item !== id) : [...selected.value, id];
  } else {
    selected.value = [id];
  }
  feedbackOverride.value = `当前已选 ${selected.value.length} 个角色`;
}

function togglePageAll(): void {
  const ids = pagedOptions.value.map((option) => option.id);
  selected.value = [...new Set([...selected.value, ...ids])];
  feedbackOverride.value = `已全选本页 ${ids.length} 个角色`;
}

function handleModeSwitch(value: boolean): void {
  innerMultiple.value = value;
  if (!value && selected.value.length > 1) {
    selected.value = [selected.value[0]];
  }
  feedbackOverride.value = value ? '已切换为多选模式（复选框）' : '已切换为单选模式（单选按钮，已保留首个已选项）';
}

function handleInput(value: string): void {
  keyword.value = value;
  page.value = 1;
}

function handleSearch(value: string): void {
  keyword.value = value;
  page.value = 1;
  feedbackOverride.value = value ? `已按「${value}」筛选候选角色` : '已展示全部候选角色';
}

function handleReset(): void {
  keyword.value = '';
  page.value = 1;
  feedbackOverride.value = '已重置搜索条件与页码（保留已选结果）';
}

function handlePageChange(nextPage: number): void {
  page.value = nextPage;
}

function handlePageSizeChange(nextSize: number): void {
  pageSize.value = nextSize;
  page.value = 1;
}

function removeSelected(id: number): void {
  selected.value = selected.value.filter((item) => item !== id);
  feedbackOverride.value = null;
}

function clearSelected(): void {
  selected.value = [];
  feedbackOverride.value = '已清空已选项';
}

function confirm(): void {
  emit('confirm', [...selected.value]);
  emit('update:modelValue', false);
}
</script>

<template>
  <PickerShell
    :model-value="modelValue"
    :title="title"
    subtitle="为账号或流程节点分配角色"
    mode="role"
    :multiple="innerMultiple"
    :testid="testid"
    :selected-items="selectedItems"
    unit="个"
    noun="角色"
    :feedback="feedbackText"
    :confirm-loading="confirmLoading"
    search-placeholder="输入角色名称 / 编码搜索"
    @update:model-value="emit('update:modelValue', $event)"
    @input="handleInput"
    @search="handleSearch"
    @reset="handleReset"
    @remove-selected="removeSelected"
    @clear-selected="clearSelected"
    @confirm="confirm"
  >
    <template #toolbar-meta>
      <span class="mode-switch">
        多选
        <el-switch
          :model-value="innerMultiple"
          size="small"
          aria-label="多选模式开关"
          :data-testid="`${testid}-multi-switch`"
          @change="handleModeSwitch($event === true)"
        />
      </span>
      <el-button
        v-if="innerMultiple"
        link
        size="small"
        class="page-all-btn"
        :data-testid="`${testid}-page-all`"
        @click="togglePageAll"
      >
        全选本页
      </el-button>
    </template>

    <div class="role-list">
      <div class="role-list-head">
        <span>角色名称与权限编码</span>
        <span>{{ innerMultiple ? '可多选 · 点击整行勾选' : '单选模式 · 点击选择唯一角色' }}</span>
      </div>
      <div
        v-for="option in pagedOptions"
        :key="option.id"
        class="role-row"
        :class="{ 'is-checked': isSelected(option.id) }"
        :data-testid="`${testid}-option-${option.id}`"
        @click="toggle(option.id)"
      >
        <el-checkbox
          v-if="innerMultiple"
          :model-value="isSelected(option.id)"
          :aria-label="`选择角色 ${option.name}`"
          @click.stop
          @change="toggle(option.id)"
        />
        <el-radio
          v-else
          :model-value="selected[0] ?? null"
          :value="option.id"
          :aria-label="`选择角色 ${option.name}`"
          @click.stop="toggle(option.id)"
        />
        <span class="role-ic"
          ><el-icon :size="16"><UserFilled /></el-icon
        ></span>
        <div class="role-name-line">
          <span class="role-name">{{ option.name }}</span>
          <span v-if="option.code" class="role-code">{{ option.code }}</span>
        </div>
        <div class="role-desc" :title="descriptionOf(option)">{{ descriptionOf(option) }}</div>
        <div class="role-members">
          <template v-if="typeof option.userCount === 'number'"
            ><b>{{ option.userCount }}</b> 人</template
          >
        </div>
      </div>
      <div v-if="filtered.length === 0" class="role-empty" :data-testid="`${testid}-empty`">暂无可选角色</div>
    </div>

    <template #pagination>
      <div v-if="filtered.length > 0" class="table-pagination">
        <span class="pg-selected-summary">已跨页选中 {{ selected.length }} 项</span>
        <ListPagination
          :page="page"
          :page-size="pageSize"
          :total="filtered.length"
          :testid="testid"
          @page-change="handlePageChange"
          @size-change="handlePageSizeChange"
        />
      </div>
    </template>
  </PickerShell>
</template>

<style scoped>
.mode-switch {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 11.5px;
  color: var(--lc-text-2);
  font-weight: 600;
}

.page-all-btn {
  color: var(--lc-brand);
  font-size: 11.5px;
  font-weight: 600;
}

.role-list {
  border: 1px solid var(--lc-border);
  border-radius: 8px;
  overflow: auto;
  max-height: 440px;
  background: var(--lc-surface);
}

.role-list-head {
  height: 36px;
  padding: 0 14px;
  background: var(--lc-surface-raised);
  border-bottom: 1px solid var(--lc-border-strong);
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11.5px;
  color: var(--lc-text-3);
  position: sticky;
  top: 0;
  z-index: 1;
}

.role-row {
  display: grid;
  grid-template-columns: 22px 34px minmax(0, 1.25fr) minmax(0, 1.1fr) auto;
  align-items: center;
  gap: 11px;
  padding: 9px 14px;
  border-bottom: 1px solid var(--lc-border);
  background: var(--lc-surface);
  cursor: pointer;
}

.role-row:last-child {
  border-bottom: 0;
}

.role-row:hover {
  background: var(--lc-hover-overlay);
}

.role-row.is-checked {
  background: var(--lc-signal-soft);
}

.role-ic {
  width: 32px;
  height: 32px;
  border-radius: 7px;
  background: var(--lc-violet-soft);
  color: var(--lc-violet);
  border: 1px solid var(--lc-violet-border);
  display: grid;
  place-items: center;
}

.role-name-line {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.role-name {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--lc-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.role-code {
  font-size: 10.5px;
  color: var(--lc-text-3);
  font-family: ui-monospace, 'SFMono-Regular', Consolas, 'Liberation Mono', monospace;
}

.role-desc {
  font-size: 11.5px;
  color: var(--lc-text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.role-members {
  text-align: right;
  font-size: 11.5px;
  color: var(--lc-text-3);
  white-space: nowrap;
}

.role-members b {
  color: var(--lc-text-2);
  font-weight: 600;
}

.role-empty {
  padding: 48px 20px;
  text-align: center;
  color: var(--lc-text-3);
  font-size: 12px;
}

.table-pagination {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 11.5px;
  color: var(--lc-text-3);
  flex-wrap: wrap;
}

.pg-selected-summary {
  font-family: ui-monospace, 'SFMono-Regular', Consolas, 'Liberation Mono', monospace;
}
</style>
