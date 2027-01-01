<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { WarningFilled } from '@element-plus/icons-vue';
import { fetchUserBriefs, searchUsers, type UserBriefItem } from '@/api/users';
import ListPagination from '@/components/ListPagination.vue';
import { useColumnSort } from '@/composables/useColumnSort';
import type { UserStatus } from '@/types/api';
import { avatarColor, avatarInitial } from '@/utils/avatar';
import ListPickerDialog from './ListPickerDialog.vue';
import PickerShell from './PickerShell.vue';

/**
 * 全局用户选择弹窗（票 #77 表格化升级，外观对齐 docs/design/v5-samples/picker.html 与 UserTable）：
 * 单选/多选；confirm 载荷为有序用户 id 数组，update:modelValue 为弹窗显隐。
 * - 显式传 options：走本地过滤/本地分页模式（ListPickerDialog），兼容旧调用；
 * - 不传 options（options === undefined）：走远程服务端分页模式（GET /api/users/search，默认 pageSize=10、防抖 300ms），
 *   共壳 PickerShell（标题栏-搜索区-已选区-表格内容区-取消/确定），表格列：勾选/姓名(头像)/账号/部门/角色/状态；
 *   支持 excludeIds / excludeDeptId 排除候选、selectedIds 初始回显与跨页勾选保留、已选标签单个移除与清空、
 *   停用警示：disableDisabled=false（默认）时停用候选可见可选（status=all，状态列警示三角 + 已选标签警示色），
 *   disableDisabled=true 时仅查启用候选（服务端默认 enabled），初始已选停用项经 /api/users/brief 回填标注「已停用」可移除。
 */
interface StaticOption {
  id: number;
  name: string;
  sub?: string;
}

interface RemoteOption {
  id: number;
  name: string;
  username: string;
  deptName: string | null;
  roleNames: string[];
  status: UserStatus;
  /** disableDisabled=true 时停用候选不可新勾（远程模式此时候选本就不含停用用户，兜底保留） */
  disabled: boolean;
}

interface SelectedEntry {
  id: number;
  name: string;
  username: string;
  status: UserStatus;
}

const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    /** 不传或显式 undefined 时启用远程分页模式；显式传数组时保持本地模式 */
    options?: StaticOption[];
    selectedIds?: number[];
    multiple?: boolean;
    title?: string;
    testid?: string;
    /** 真正从候选排除；若同时出现在 selectedIds 中也不会自动带入选中结果 */
    excludeIds?: number[];
    /** 远程模式下排除已属于该部门的候选（服务端 NOT EXISTS） */
    excludeDeptId?: number | null;
    /** 远程模式初始每页条数（默认 10，对齐确认稿） */
    pageSize?: number;
    /** 停用用户不可新选：候选仅查启用用户（组织入口保持旧契约）；默认 false 停用可选带警示 */
    disableDisabled?: boolean;
    /** 调用方确认提交中的 loading 防重复点击 */
    confirmLoading?: boolean;
  }>(),
  {
    options: undefined,
    selectedIds: () => [],
    multiple: false,
    title: '选择用户',
    testid: 'user-picker',
    excludeIds: () => [],
    excludeDeptId: undefined,
    pageSize: 10,
    disableDisabled: false,
    confirmLoading: false,
  },
);

const emit = defineEmits<{
  (e: 'update:modelValue', visible: boolean): void;
  (e: 'confirm', ids: number[]): void;
}>();

const isRemote = computed(() => props.options === undefined);
const excludeSet = computed(() => new Set(props.excludeIds));

// ---------- 本地模式（排除 excludeIds，并在回传时二次过滤） ----------
const staticOptions = computed(() => (props.options ?? []).filter((option) => !excludeSet.value.has(option.id)));
const staticSelectedIds = computed(() => props.selectedIds.filter((id) => !excludeSet.value.has(id)));

function filterExcludedIds(ids: number[]): number[] {
  return ids.filter((id) => !excludeSet.value.has(id));
}

function handleStaticConfirm(ids: number[]): void {
  emit('confirm', filterExcludedIds(ids));
}

// ---------- 远程模式 ----------
const keyword = ref('');
const page = ref(1);
const innerPageSize = ref<number>(props.pageSize);
const total = ref(0);
const loading = ref(false);
const loadError = ref('');
const remoteOptions = ref<RemoteOption[]>([]);
/**
 * 列排序（ADR-0026）：原生表格默认 createdAt 倒序（最新在前）；姓名/账号/状态可排，
 * 部门/角色为派生展示列不显示排序箭头；排序变化重置到第 1 页并重新查询，重新打开弹窗恢复默认。
 */
const {
  sortField,
  sortOrder,
  resetSort,
  handleSortChange: applySortChange,
} = useColumnSort({
  onChange: () => {
    page.value = 1;
    clearSearchTimer();
    void loadCandidates();
  },
});
const selectedMap = ref<Map<number, SelectedEntry>>(new Map());
const selectedList = computed(() => [...selectedMap.value.values()]);
const selectedItems = computed(() =>
  selectedList.value.map((item) => ({ id: item.id, name: item.name, warn: item.status === 'disabled' })),
);
const feedbackOverride = ref<string | null>(null);
const feedbackAlert = ref(false);
const feedbackText = computed(
  () => feedbackOverride.value ?? `已选 ${selectedList.value.length} 人 · 跨页勾选状态自动保留`,
);

let searchTimer: ReturnType<typeof setTimeout> | null = null;
let candidateController: AbortController | null = null;
let candidateSeq = 0;
let initSeq = 0;
let disposed = false;

function setFeedback(text: string | null, alert = false): void {
  feedbackOverride.value = text;
  feedbackAlert.value = alert;
}

function clearSearchTimer(): void {
  if (searchTimer !== null) {
    clearTimeout(searchTimer);
    searchTimer = null;
  }
}

function cancelRemoteRequests(): void {
  clearSearchTimer();
  candidateController?.abort();
  candidateController = null;
  candidateSeq += 1;
  initSeq += 1;
}

async function initializeRemote(): Promise<void> {
  cancelRemoteRequests();
  const currentInit = initSeq;
  keyword.value = '';
  page.value = 1;
  innerPageSize.value = props.pageSize;
  total.value = 0;
  loadError.value = '';
  remoteOptions.value = [];
  selectedMap.value = new Map();
  resetSort();
  setFeedback(null);

  const initialIds = [...new Set(props.selectedIds)].filter((id) => !excludeSet.value.has(id));
  const briefTask = (async () => {
    if (initialIds.length === 0) return;
    let briefs: UserBriefItem[];
    try {
      briefs = await fetchUserBriefs(initialIds);
    } catch {
      briefs = initialIds.map((id) => ({ id, name: `用户 #${id}`, username: '', deptName: null, status: 'enabled' }));
    }
    if (disposed || currentInit !== initSeq || !props.modelValue) return;
    const briefById = new Map(briefs.map((item) => [item.id, item]));
    const next = new Map<number, SelectedEntry>();
    for (const id of initialIds) {
      const brief = briefById.get(id);
      if (brief) {
        next.set(id, { id: brief.id, name: brief.name, username: brief.username, status: brief.status });
      }
    }
    selectedMap.value = next;
  })();

  void loadCandidates();
  await briefTask;
}

async function loadCandidates(): Promise<void> {
  candidateController?.abort();
  const controller = new AbortController();
  candidateController = controller;
  const seq = ++candidateSeq;
  loading.value = true;
  loadError.value = '';
  try {
    const result = await searchUsers(
      {
        page: page.value,
        pageSize: innerPageSize.value,
        keyword: keyword.value.trim() || undefined,
        excludeIds: props.excludeIds,
        excludeDeptId: props.excludeDeptId ?? undefined,
        // 默认停用候选可见可选（带警示）；disableDisabled=true 保持服务端默认仅启用
        status: props.disableDisabled ? undefined : 'all',
        sortField: sortField.value,
        sortOrder: sortOrder.value,
      },
      controller.signal,
    );
    if (disposed || seq !== candidateSeq || controller.signal.aborted || !props.modelValue) {
      return;
    }
    remoteOptions.value = result.list.map((item) => ({
      id: item.id,
      name: item.name,
      username: item.username,
      deptName: item.deptName,
      roleNames: item.roleNames ?? [],
      status: item.status,
      disabled: props.disableDisabled && item.status !== 'enabled',
    }));
    total.value = result.total;
    page.value = result.page;
  } catch {
    if (disposed || seq !== candidateSeq || controller.signal.aborted || !props.modelValue) {
      return;
    }
    remoteOptions.value = [];
    total.value = 0;
    loadError.value = '用户列表加载失败，请稍后重试';
    setFeedback('用户列表加载失败，可点击重新加载', true);
  } finally {
    if (seq === candidateSeq) {
      loading.value = false;
    }
  }
}

watch(
  () => props.modelValue,
  (visible) => {
    if (!isRemote.value) return;
    if (visible) {
      void initializeRemote();
    } else {
      cancelRemoteRequests();
      loading.value = false;
    }
  },
  { immediate: true },
);

function handleKeywordInput(value: string): void {
  keyword.value = value;
  page.value = 1;
  clearSearchTimer();
  searchTimer = setTimeout(() => {
    searchTimer = null;
    void loadCandidates();
  }, 300);
}

function handleSearch(value: string): void {
  keyword.value = value;
  page.value = 1;
  clearSearchTimer();
  setFeedback(value ? `已按「${value}」筛选候选用户` : '已展示全部候选用户');
  void loadCandidates();
}

function handleReset(): void {
  keyword.value = '';
  page.value = 1;
  clearSearchTimer();
  setFeedback('已重置搜索条件与页码（保留已选结果）');
  void loadCandidates();
}

function handlePageChange(nextPage: number): void {
  page.value = nextPage;
  clearSearchTimer();
  void loadCandidates();
}

function handlePageSizeChange(nextSize: number): void {
  innerPageSize.value = nextSize;
  page.value = 1;
  clearSearchTimer();
  void loadCandidates();
}

/** 表头点击循环：asc → desc → 取消回默认（createdAt 倒序） */
function toggleColumnSort(field: string): void {
  if (sortField.value !== field) {
    applySortChange({ prop: field, order: 'ascending' });
  } else if (sortOrder.value === 'asc') {
    applySortChange({ prop: field, order: 'descending' });
  } else {
    applySortChange({ prop: field, order: null });
  }
}

function ariaSortOf(field: string): 'ascending' | 'descending' | undefined {
  if (sortField.value !== field) {
    return undefined;
  }
  return sortOrder.value === 'asc' ? 'ascending' : 'descending';
}

function isSelected(id: number): boolean {
  return selectedMap.value.has(id);
}

function updateSelected(mutator: (draft: Map<number, SelectedEntry>) => void): void {
  const next = new Map(selectedMap.value);
  mutator(next);
  selectedMap.value = next;
}

function toggleOption(option: RemoteOption): void {
  if (option.disabled && !isSelected(option.id)) {
    setFeedback(`不可选择：「${option.name}」已停用`, true);
    return;
  }
  const wasSelected = isSelected(option.id);
  updateSelected((draft) => {
    if (draft.has(option.id)) {
      draft.delete(option.id);
    } else {
      if (!props.multiple) draft.clear();
      draft.set(option.id, {
        id: option.id,
        name: option.name,
        username: option.username,
        status: option.status,
      });
    }
  });
  if (!wasSelected && option.status === 'disabled') {
    setFeedback(`已选择停用账号「${option.name}」，提交前请确认其业务状态`, true);
  } else {
    setFeedback(null);
  }
}

/** 本页可勾选项（停用禁选项除外）：表头全选/半选状态 */
const pageSelectableOptions = computed(() => remoteOptions.value.filter((option) => !option.disabled));
const pageAllChecked = computed(
  () => pageSelectableOptions.value.length > 0 && pageSelectableOptions.value.every((option) => isSelected(option.id)),
);
const pageIndeterminate = computed(
  () => !pageAllChecked.value && pageSelectableOptions.value.some((option) => isSelected(option.id)),
);

function togglePageAll(checked: boolean): void {
  const ids = pageSelectableOptions.value.map((option) => option.id);
  updateSelected((draft) => {
    if (checked) {
      for (const option of pageSelectableOptions.value) {
        if (!draft.has(option.id)) {
          draft.set(option.id, {
            id: option.id,
            name: option.name,
            username: option.username,
            status: option.status,
          });
        }
      }
    } else {
      for (const id of ids) draft.delete(id);
    }
  });
  setFeedback(checked ? '已勾选本页全部可选用户（停用禁选项保持禁用）' : '已取消本页勾选');
}

function removeSelected(id: number): void {
  updateSelected((draft) => {
    draft.delete(id);
  });
  setFeedback(null);
}

function clearSelected(): void {
  selectedMap.value = new Map();
  setFeedback('已清空已选项');
}

function confirm(): void {
  emit('confirm', filterExcludedIds(selectedList.value.map((item) => item.id)));
  emit('update:modelValue', false);
}

onBeforeUnmount(() => {
  disposed = true;
  cancelRemoteRequests();
});
</script>

<template>
  <ListPickerDialog
    v-if="!isRemote"
    :model-value="modelValue"
    :title="title"
    :options="staticOptions"
    :selected-ids="staticSelectedIds"
    :multiple="multiple"
    :testid="testid"
    empty-text="暂无可选用户"
    @update:model-value="emit('update:modelValue', $event)"
    @confirm="handleStaticConfirm"
  />
  <PickerShell
    v-else
    :model-value="modelValue"
    :title="title"
    subtitle="远程分页 · 支持跨页勾选保留"
    mode="user"
    :multiple="multiple"
    :testid="testid"
    :selected-items="selectedItems"
    unit="人"
    noun="用户"
    :feedback="feedbackText"
    :feedback-alert="feedbackAlert"
    :confirm-loading="confirmLoading"
    search-placeholder="搜索账号 / 姓名 / 部门 / 角色"
    @update:model-value="emit('update:modelValue', $event)"
    @input="handleKeywordInput"
    @search="handleSearch"
    @reset="handleReset"
    @remove-selected="removeSelected"
    @clear-selected="clearSelected"
    @confirm="confirm"
  >
    <template #toolbar-meta>
      <span v-if="disableDisabled" class="picker-meta-hint">停用账号不在候选中</span>
      <span v-else class="picker-meta-hint is-warn">
        <el-icon class="picker-meta-warn"><WarningFilled /></el-icon>
        停用账号可选，已选标签带警示
      </span>
    </template>

    <template #extra>
      <div v-if="loadError" class="picker-load-error" :data-testid="`${testid}-load-error`">
        <span>{{ loadError }}</span>
        <el-button size="small" type="primary" :data-testid="`${testid}-reload`" @click="loadCandidates">
          重新加载
        </el-button>
      </div>
    </template>

    <div v-loading="loading" class="picker-table-box">
      <table class="picker-user-table">
        <colgroup>
          <col style="width: 42px" />
          <col style="width: 188px" />
          <col style="width: 114px" />
          <col style="width: 188px" />
          <col />
          <col style="width: 112px" />
        </colgroup>
        <thead>
          <tr>
            <th class="picker-check-col">
              <el-checkbox
                v-if="multiple"
                :model-value="pageAllChecked"
                :indeterminate="pageIndeterminate"
                aria-label="全选本页可选用户"
                :data-testid="`${testid}-select-all`"
                @change="togglePageAll($event === true)"
              />
            </th>
            <th :aria-sort="ariaSortOf('name')">
              <button
                type="button"
                class="picker-sort-btn"
                :class="{ 'is-active': sortField === 'name' }"
                :data-testid="`${testid}-sort-name`"
                @click="toggleColumnSort('name')"
              >
                姓名
                <span class="picker-sort-caret" aria-hidden="true">
                  <i class="caret is-asc" :class="{ 'is-on': sortField === 'name' && sortOrder === 'asc' }"></i>
                  <i class="caret is-desc" :class="{ 'is-on': sortField === 'name' && sortOrder === 'desc' }"></i>
                </span>
              </button>
            </th>
            <th :aria-sort="ariaSortOf('username')">
              <button
                type="button"
                class="picker-sort-btn"
                :class="{ 'is-active': sortField === 'username' }"
                :data-testid="`${testid}-sort-username`"
                @click="toggleColumnSort('username')"
              >
                账号
                <span class="picker-sort-caret" aria-hidden="true">
                  <i class="caret is-asc" :class="{ 'is-on': sortField === 'username' && sortOrder === 'asc' }"></i>
                  <i class="caret is-desc" :class="{ 'is-on': sortField === 'username' && sortOrder === 'desc' }"></i>
                </span>
              </button>
            </th>
            <th>部门</th>
            <th>角色</th>
            <th :aria-sort="ariaSortOf('status')">
              <button
                type="button"
                class="picker-sort-btn"
                :class="{ 'is-active': sortField === 'status' }"
                :data-testid="`${testid}-sort-status`"
                @click="toggleColumnSort('status')"
              >
                状态
                <span class="picker-sort-caret" aria-hidden="true">
                  <i class="caret is-asc" :class="{ 'is-on': sortField === 'status' && sortOrder === 'asc' }"></i>
                  <i class="caret is-desc" :class="{ 'is-on': sortField === 'status' && sortOrder === 'desc' }"></i>
                </span>
              </button>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="option in remoteOptions"
            :key="option.id"
            class="picker-option"
            :class="{
              'is-selected': isSelected(option.id),
              'is-disabled-row': option.disabled && !isSelected(option.id),
            }"
            :data-testid="`${testid}-option-${option.id}`"
            :title="
              option.disabled && !isSelected(option.id) ? `「${option.name}」已停用，不可选择` : '点击行可切换勾选'
            "
            @click="toggleOption(option)"
          >
            <td class="picker-check-col">
              <el-checkbox
                v-if="multiple"
                :model-value="isSelected(option.id)"
                :disabled="option.disabled && !isSelected(option.id)"
                :aria-label="`选择 ${option.name}`"
                @click.stop
                @change="toggleOption(option)"
              />
              <el-radio
                v-else
                :model-value="isSelected(option.id) ? option.id : null"
                :value="option.id"
                :disabled="option.disabled && !isSelected(option.id)"
                :aria-label="`选择 ${option.name}`"
                @click.stop="toggleOption(option)"
              />
            </td>
            <td>
              <div class="u-name-cell">
                <span class="picker-avatar" :style="{ background: avatarColor(option.name) }">
                  {{ avatarInitial(option.name) }}
                </span>
                <span class="picker-option-name">{{ option.name }}</span>
              </div>
            </td>
            <td>
              <span class="u-account">{{ option.username }}</span>
            </td>
            <td>
              <span class="u-dept" :title="option.deptName || '未分配部门'">{{ option.deptName || '未分配部门' }}</span>
            </td>
            <td>
              <span v-if="option.roleNames.length" class="u-roles-cell">
                <el-tag
                  v-for="roleName in option.roleNames"
                  :key="roleName"
                  size="small"
                  type="info"
                  class="u-role-tag"
                >
                  {{ roleName }}
                </el-tag>
              </span>
              <span v-else class="u-empty">—</span>
            </td>
            <td>
              <div class="status-cell">
                <el-tag size="small" :type="option.status === 'enabled' ? 'success' : 'danger'">
                  {{ option.status === 'enabled' ? '启用' : '停用' }}
                </el-tag>
                <el-icon
                  v-if="option.status === 'disabled'"
                  class="warn-mark"
                  title="停用账号：提交前请留意账号状态"
                  :data-testid="`${testid}-warn-${option.id}`"
                >
                  <WarningFilled />
                </el-icon>
              </div>
            </td>
          </tr>
          <tr v-if="!loading && remoteOptions.length === 0 && !loadError">
            <td colspan="6" class="picker-empty" :data-testid="`${testid}-empty`">暂无可选用户</td>
          </tr>
        </tbody>
      </table>
    </div>

    <template #pagination>
      <div v-if="total > 0" class="table-pagination">
        <span class="pg-selected-summary" :data-testid="`${testid}-cross-page-count`">
          已跨页选中 {{ selectedList.length }} 项
        </span>
        <ListPagination
          :page="page"
          :page-size="innerPageSize"
          :total="total"
          :testid="testid"
          @page-change="handlePageChange"
          @size-change="handlePageSizeChange"
        />
      </div>
    </template>
  </PickerShell>
</template>

<style scoped>
.picker-meta-hint {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  color: var(--lc-text-3);
}

.picker-meta-hint.is-warn {
  color: var(--lc-signal-text);
}

.picker-meta-warn {
  vertical-align: -2px;
}

.picker-load-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 11px;
  border-radius: 7px;
  background: var(--lc-danger-bg);
  border: 1px solid var(--lc-danger-border);
  color: var(--lc-danger-text);
  font-size: 12px;
}

.picker-table-box {
  border: 1px solid var(--lc-border);
  border-radius: 8px;
  overflow: auto;
  max-height: 440px;
  min-height: 160px;
  background: var(--lc-surface);
}

.picker-user-table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
}

.picker-user-table th {
  height: 36px;
  padding: 0 10px;
  background: var(--lc-surface-raised);
  color: var(--lc-text-3);
  font-size: 11.5px;
  font-weight: 600;
  text-align: left;
  border-bottom: 1px solid var(--lc-border-strong);
  white-space: nowrap;
  position: sticky;
  top: 0;
  z-index: 1;
}

.picker-sort-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin: 0;
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  cursor: pointer;
}

.picker-sort-btn:hover,
.picker-sort-btn.is-active {
  color: var(--lc-text);
}

.picker-sort-caret {
  display: inline-flex;
  flex-direction: column;
  gap: 2px;
}

.picker-sort-caret .caret {
  width: 0;
  height: 0;
  border-left: 3.5px solid transparent;
  border-right: 3.5px solid transparent;
}

.picker-sort-caret .caret.is-asc {
  border-bottom: 4px solid var(--lc-text-faint);
}

.picker-sort-caret .caret.is-desc {
  border-top: 4px solid var(--lc-text-faint);
}

.picker-sort-caret .caret.is-on {
  border-bottom-color: var(--lc-signal);
  border-top-color: var(--lc-signal);
}

.picker-user-table td {
  height: 44px;
  padding: 0 10px;
  border-bottom: 1px solid var(--lc-border);
  font-size: 12.5px;
  color: var(--lc-text-2);
  vertical-align: middle;
}

.picker-user-table tbody tr:last-child td {
  border-bottom: 0;
}

.picker-user-table tbody tr.picker-option {
  background: var(--lc-surface);
  transition: background-color 0.12s ease;
  cursor: pointer;
}

.picker-user-table tbody tr.picker-option:hover td {
  background: var(--lc-hover-overlay);
}

.picker-user-table tbody tr.is-selected td {
  background: var(--lc-signal-soft);
}

.picker-user-table tbody tr.is-disabled-row td {
  background: var(--lc-surface-sunken);
  color: var(--lc-text-3);
  cursor: not-allowed;
}

.picker-user-table tbody tr.is-disabled-row:hover td {
  background: var(--lc-surface-raised);
}

.picker-check-col {
  text-align: center;
}

.u-name-cell {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.picker-option-name {
  font-weight: 600;
  color: var(--lc-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.picker-avatar {
  width: 27px;
  height: 27px;
  border-radius: 50%;
  flex: none;
  display: inline-grid;
  place-items: center;
  color: var(--lc-avatar-text);
  font-size: 11.5px;
  font-weight: 700;
}

.u-account {
  font-family: ui-monospace, 'SFMono-Regular', Consolas, 'Liberation Mono', monospace;
  font-size: 12px;
  color: var(--lc-text-2);
  white-space: nowrap;
}

.u-dept {
  color: var(--lc-text-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  display: block;
}

.u-roles-cell {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 4px;
  max-width: 100%;
}

.u-role-tag {
  margin: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  font-weight: 500;
}

.u-empty {
  color: var(--lc-text-faint);
}

.status-cell {
  display: flex;
  align-items: center;
  gap: 5px;
}

.warn-mark {
  color: var(--lc-signal-text);
  display: inline-flex;
  cursor: help;
}

.picker-empty {
  text-align: center;
  height: 120px;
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
