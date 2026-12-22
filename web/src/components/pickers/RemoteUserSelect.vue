<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ElSelectV2 } from 'element-plus';
import { fetchUserBriefs, searchUsers, type UserBriefItem } from '@/api/users';

/**
 * 全局内联虚拟用户下拉（基于 Element Plus el-select-v2 虚拟选项列表）：
 * - modelValue：单选 number | null；多选 number[]（multiple=true 时统一返回 number[]，单选返回 number | null）；
 * - change 与 update:modelValue 均在用户改变值时触发，载荷相同（均为上述值格式）；纯回显缓存加载不触发事件；
 * - excludeIds 在最终下拉 options 兜底过滤；label 固定为「姓名（主部门名或未分配部门 / 账号）」；
 * - 每次仅把服务端当页 ≤pageSize（默认 20）项放入 :options，已选不在当页的项经 /api/users/brief 回填并按 Map 去重合并，
 *   不额外 v-for 渲染 el-option，保证展开下拉时 DOM option 节点数受虚拟列表控制。
 */
const props = withDefaults(
  defineProps<{
    modelValue?: number | number[] | null;
    multiple?: boolean;
    placeholder?: string;
    disabled?: boolean;
    excludeIds?: number[];
    pageSize?: number;
    testid?: string;
  }>(),
  {
    modelValue: null,
    multiple: false,
    placeholder: '请选择用户',
    disabled: false,
    excludeIds: () => [],
    pageSize: 20,
    testid: 'remote-user-select',
  },
);

const emit = defineEmits<{
  (e: 'update:modelValue', value: number | number[] | null): void;
  (e: 'change', value: number | number[] | null): void;
}>();

const selectedIds = computed<number[]>(() => {
  const raw = props.modelValue;
  const list = Array.isArray(raw) ? raw : raw === null || raw === undefined ? [] : [raw];
  return list.filter((id) => typeof id === 'number' && Number.isSafeInteger(id));
});

const selectModel = computed<number | number[] | null>(() =>
  props.multiple ? [...selectedIds.value] : (selectedIds.value[0] ?? null),
);

const currentPageItems = ref<UserBriefItem[]>([]);
const briefCache = ref<Map<number, UserBriefItem>>(new Map());
const loading = ref(false);

const selectOptions = computed<Array<{ value: number; label: string }>>(() => {
  const excluded = new Set(props.excludeIds);
  const seen = new Set<number>();
  const result: Array<{ value: number; label: string }> = [];
  const pushItem = (item: UserBriefItem) => {
    if (excluded.has(item.id) || seen.has(item.id)) return;
    seen.add(item.id);
    result.push({
      value: item.id,
      label: `${item.name}（${item.deptName || '未分配部门'} / ${item.username}）`,
    });
  };
  for (const item of currentPageItems.value) pushItem(item);
  for (const id of selectedIds.value) {
    const cached = briefCache.value.get(id);
    if (cached) pushItem(cached);
  }
  return result;
});

let disposed = false;
let searchTimer: ReturnType<typeof setTimeout> | null = null;
let searchController: AbortController | null = null;
let searchSeq = 0;
let loadedOnce = false;
const pendingBriefIds = new Set<number>();

function toCacheItem(item: {
  id: number;
  name: string;
  username: string;
  deptName: string | null;
  status: UserBriefItem['status'];
}): UserBriefItem {
  return { id: item.id, name: item.name, username: item.username, deptName: item.deptName, status: item.status };
}

async function ensureSelectedBriefs(ids: number[]): Promise<void> {
  const cached = briefCache.value;
  const missing = [...new Set(ids)].filter((id) => !cached.has(id) && !pendingBriefIds.has(id));
  if (missing.length === 0) return;
  for (const id of missing) pendingBriefIds.add(id);
  try {
    const items = await fetchUserBriefs(missing);
    if (disposed) return;
    const next = new Map(briefCache.value);
    for (const item of items) next.set(item.id, item);
    briefCache.value = next;
  } catch {
    // 回显失败不阻断下拉打开与重新搜索；下次 modelValue 变化时会重试
  } finally {
    for (const id of missing) pendingBriefIds.delete(id);
  }
}

async function loadPage(keyword: string): Promise<void> {
  searchController?.abort();
  const controller = new AbortController();
  searchController = controller;
  const seq = ++searchSeq;
  loading.value = true;
  try {
    const result = await searchUsers(
      { page: 1, pageSize: props.pageSize, keyword: keyword.trim() || undefined, excludeIds: props.excludeIds },
      controller.signal,
    );
    if (disposed || seq !== searchSeq || controller.signal.aborted) return;
    currentPageItems.value = result.list.map(toCacheItem);
    loadedOnce = true;
    const next = new Map(briefCache.value);
    for (const item of result.list) next.set(item.id, toCacheItem(item));
    briefCache.value = next;
  } catch {
    if (disposed || seq !== searchSeq || controller.signal.aborted) return;
    currentPageItems.value = [];
  } finally {
    if (seq === searchSeq) loading.value = false;
  }
}

function scheduleSearch(keyword: string, delayMs = 250): void {
  if (searchTimer !== null) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    searchTimer = null;
    void loadPage(keyword);
  }, delayMs);
}

function handleRemoteMethod(query: string): void {
  scheduleSearch(query, 250);
}

function handleVisibleChange(visible: boolean): void {
  if (visible) {
    scheduleSearch('', 0);
    void ensureSelectedBriefs(selectedIds.value);
  }
}

function handleFocus(): void {
  if (!loadedOnce) scheduleSearch('', 0);
}

function handleUpdateModelValue(value: number | number[] | null | undefined): void {
  const normalized = props.multiple
    ? (Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]).map(Number)
    : Array.isArray(value)
      ? (value[0] ?? null)
      : value === undefined || value === null
        ? null
        : Number(value);
  emit('update:modelValue', normalized);
  emit('change', normalized);
}

watch(
  () => props.modelValue,
  () => {
    void ensureSelectedBriefs(selectedIds.value);
  },
  { deep: true },
);

onMounted(() => {
  void ensureSelectedBriefs(selectedIds.value);
});

onBeforeUnmount(() => {
  disposed = true;
  if (searchTimer !== null) clearTimeout(searchTimer);
  searchController?.abort();
  searchSeq += 1;
});
</script>

<template>
  <ElSelectV2
    :model-value="selectModel"
    :options="selectOptions"
    :multiple="multiple"
    :placeholder="placeholder"
    :disabled="disabled"
    :loading="loading"
    filterable
    remote
    clearable
    :remote-method="handleRemoteMethod"
    :popper-class="`${testid}-popper`"
    :data-testid="testid"
    class="remote-user-select"
    @visible-change="handleVisibleChange"
    @focus="handleFocus"
    @update:model-value="handleUpdateModelValue"
  />
</template>

<style scoped>
.remote-user-select {
  width: 100%;
}
</style>
