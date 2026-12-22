<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { fetchUserBriefs, searchUsers, type UserBriefItem } from '@/api/users';
import ListPagination from '@/components/ListPagination.vue';
import type { UserStatus } from '@/types/api';
import ListPickerDialog from './ListPickerDialog.vue';

/**
 * 全局用户选择弹窗（单选/多选；confirm 载荷为有序用户 id 数组，update:modelValue 为弹窗显隐）：
 * - 显式传 options：走原有本地过滤/本地分页模式（默认每页 10 条），兼容旧调用；
 * - 不传 options（options === undefined）：走远程服务端分页模式（GET /api/users/search，默认 pageSize=20、防抖 300ms），
 *   支持 excludeIds / excludeDeptId 排除候选、selectedIds 初始回显与跨页勾选保留、右侧已选 el-tag 单个移除、
 *   disableDisabled 停用项不可新勾（初始已选停用项经 /api/users/brief 回填并标注「已停用」，可点 tag 移除）。
 */
interface StaticOption {
  id: number;
  name: string;
  sub?: string;
}

interface RemoteOption extends StaticOption {
  disabled: boolean;
  status: UserStatus;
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
    /** 远程模式初始每页条数（默认 20） */
    pageSize?: number;
    /** 停用用户候选禁用勾选（已选停用负责人仍可在已选标签区移除） */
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
    pageSize: 20,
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
const remoteOptions = ref<RemoteOption[]>([]);
const selectedMap = ref<Map<number, SelectedEntry>>(new Map());
const selectedList = computed(() => [...selectedMap.value.values()]);

let searchTimer: ReturnType<typeof setTimeout> | null = null;
let candidateController: AbortController | null = null;
let candidateSeq = 0;
let initSeq = 0;
let disposed = false;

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
  remoteOptions.value = [];
  selectedMap.value = new Map();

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
  try {
    const result = await searchUsers(
      {
        page: page.value,
        pageSize: innerPageSize.value,
        keyword: keyword.value.trim() || undefined,
        excludeIds: props.excludeIds,
        excludeDeptId: props.excludeDeptId ?? undefined,
      },
      controller.signal,
    );
    if (disposed || seq !== candidateSeq || controller.signal.aborted || !props.modelValue) {
      return;
    }
    remoteOptions.value = result.list.map((item) => ({
      id: item.id,
      name: item.name,
      sub: `${item.deptName || '未分配部门'} / ${item.username}`,
      disabled: props.disableDisabled && item.status !== 'enabled',
      status: item.status,
    }));
    total.value = result.total;
    page.value = result.page;
  } catch {
    if (disposed || seq !== candidateSeq || controller.signal.aborted) {
      return;
    }
    remoteOptions.value = [];
    total.value = 0;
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

function isSelected(id: number): boolean {
  return selectedMap.value.has(id);
}

function updateSelected(mutator: (draft: Map<number, SelectedEntry>) => void): void {
  const next = new Map(selectedMap.value);
  mutator(next);
  selectedMap.value = next;
}

function toggleOption(option: RemoteOption): void {
  if (option.disabled && !isSelected(option.id)) return;
  updateSelected((draft) => {
    if (draft.has(option.id)) {
      draft.delete(option.id);
    } else {
      if (!props.multiple) draft.clear();
      draft.set(option.id, {
        id: option.id,
        name: option.name,
        username: '',
        status: option.status,
      });
    }
  });
}

function removeSelected(id: number): void {
  updateSelected((draft) => {
    draft.delete(id);
  });
}

function close(): void {
  emit('update:modelValue', false);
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
  <el-dialog
    v-else
    :model-value="modelValue"
    :title="title"
    width="620px"
    :close-on-click-modal="false"
    append-to-body
    destroy-on-close
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="picker-dialog-body" :data-testid="`${testid}-dialog`">
      <el-input
        :model-value="keyword"
        class="picker-search"
        placeholder="输入姓名或账号搜索"
        clearable
        size="small"
        autocomplete="off"
        :data-testid="`${testid}-search`"
        @input="handleKeywordInput"
      />

      <div class="picker-selected" :data-testid="`${testid}-selected`">
        <div class="picker-selected-summary">
          已选 <span :data-testid="`${testid}-selected-count`">{{ selectedList.length }}</span> 人（点击 × 可移除）
        </div>
        <div class="picker-selected-tags">
          <el-tag
            v-for="item in selectedList"
            :key="item.id"
            size="small"
            :type="item.status === 'disabled' ? 'info' : 'primary'"
            closable
            :disable-transitions="true"
            class="picker-selected-tag"
            :data-testid="`${testid}-selected-tag-${item.id}`"
            @close.stop="removeSelected(item.id)"
            @click.stop
          >
            {{ item.name }}<template v-if="item.status === 'disabled'">（已停用）</template>
          </el-tag>
        </div>
      </div>

      <div v-loading="loading" class="picker-list">
        <div
          v-for="option in remoteOptions"
          :key="option.id"
          class="picker-option"
          :class="{ 'is-selected': isSelected(option.id), 'is-disabled': option.disabled && !isSelected(option.id) }"
          :data-testid="`${testid}-option-${option.id}`"
          @click="toggleOption(option)"
        >
          <el-checkbox
            v-if="multiple"
            :model-value="isSelected(option.id)"
            :disabled="option.disabled && !isSelected(option.id)"
            class="picker-checkbox"
            @click.stop
            @change="toggleOption(option)"
          />
          <el-radio
            v-else
            :model-value="isSelected(option.id) ? option.id : null"
            :value="option.id"
            class="picker-radio"
            @click.stop="toggleOption(option)"
          />
          <span class="picker-option-name">{{ option.name }}</span>
          <span v-if="option.disabled && isSelected(option.id)" class="picker-option-disabled">（已停用）</span>
          <span v-if="option.sub" class="picker-option-sub">{{ option.sub }}</span>
        </div>
        <div v-if="!loading && remoteOptions.length === 0" class="picker-empty" :data-testid="`${testid}-empty`">
          暂无可选用户
        </div>
      </div>

      <div v-if="total > 0" class="picker-pagination">
        <ListPagination
          :page="page"
          :page-size="innerPageSize"
          :total="total"
          :testid="testid"
          @page-change="handlePageChange"
          @size-change="handlePageSizeChange"
        />
      </div>
    </div>
    <template #footer>
      <el-button size="small" :data-testid="`${testid}-cancel`" @click="close">取消</el-button>
      <el-button
        size="small"
        type="primary"
        :loading="confirmLoading"
        :data-testid="`${testid}-confirm`"
        @click="confirm"
      >
        确定
      </el-button>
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

.picker-selected {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 6px 8px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-sm);
  background: var(--lc-surface);
}

.picker-selected-summary {
  font-size: 12px;
  color: var(--lc-text-muted);
}

.picker-selected-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  max-height: 84px;
  overflow: auto;
}

.picker-selected-tag {
  margin: 0;
}

.picker-list {
  max-height: 320px;
  min-height: 160px;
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

.picker-option.is-disabled {
  cursor: not-allowed;
  opacity: 0.6;
}

.picker-option-name {
  font-weight: 500;
  color: var(--lc-text);
}

.picker-option-sub,
.picker-option-disabled {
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
