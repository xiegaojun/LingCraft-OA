<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { fetchUserBriefs, type UserBriefItem } from '@/api/users';
import UserPickerDialog from './UserPickerDialog.vue';

/**
 * 全局用户选择触发器（票 #77，替代退役的 RemoteUserSelect 内联下拉）：
 * 「触发器 + 已选标签 → 点开全局表格化弹窗」统一入口形态（流程设计器审批/抄送、提交发起人自选、
 * 表单 userSelect 字段、视图用户搜索项、审批转交复用）。
 * modelValue 契约与旧 RemoteUserSelect 一致：单选 number | null；多选 number[]；
 * update:modelValue 与 change 均在用户改变值时触发（弹窗确定 / 标签单删），纯回显 brief 加载不触发事件；
 * 已选不在当页的项经 /api/users/brief 回填姓名与停用状态（停用标签带「（已停用）」警示）。
 */
const props = withDefaults(
  defineProps<{
    modelValue?: number | number[] | null;
    multiple?: boolean;
    placeholder?: string;
    /** 弹窗标题（缺省「选择用户」） */
    dialogTitle?: string;
    disabled?: boolean;
    excludeIds?: number[];
    testid?: string;
  }>(),
  {
    modelValue: null,
    multiple: false,
    placeholder: '请选择用户',
    dialogTitle: '选择用户',
    disabled: false,
    excludeIds: () => [],
    testid: 'user-picker-trigger',
  },
);

const emit = defineEmits<{
  (e: 'update:modelValue', value: number | number[] | null): void;
  (e: 'change', value: number | number[] | null): void;
}>();

const selectedIds = computed<number[]>(() => {
  const raw = props.modelValue;
  const list = Array.isArray(raw) ? raw : raw === null || raw === undefined ? [] : [raw];
  return list.filter((id) => typeof id === 'number' && Number.isSafeInteger(id) && id > 0);
});

const briefCache = ref<Map<number, UserBriefItem>>(new Map());
const pickerVisible = ref(false);
let disposed = false;
const pendingBriefIds = new Set<number>();

const selectedEntries = computed(() =>
  selectedIds.value.map((id) => {
    const brief = briefCache.value.get(id);
    return { id, name: brief?.name ?? `用户 #${id}`, status: brief?.status ?? 'enabled' };
  }),
);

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
    // 回显失败不阻断触发器打开与重新选择；下次 modelValue 变化时会重试
  } finally {
    for (const id of missing) pendingBriefIds.delete(id);
  }
}

function emitValue(value: number | number[] | null): void {
  emit('update:modelValue', value);
  emit('change', value);
}

function open(): void {
  if (props.disabled) return;
  pickerVisible.value = true;
}

function remove(id: number): void {
  if (props.disabled) return;
  emitValue(props.multiple ? selectedIds.value.filter((item) => item !== id) : null);
}

function handleConfirm(ids: number[]): void {
  const normalized = props.multiple ? [...ids] : (ids[0] ?? null);
  emitValue(normalized);
  void ensureSelectedBriefs(ids);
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
});
</script>

<template>
  <div
    class="user-picker-trigger"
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
      :class="{ 'is-warn': entry.status === 'disabled' }"
      :data-testid="`${testid}-tag-${entry.id}`"
      @close="remove(entry.id)"
    >
      {{ entry.name }}{{ entry.status === 'disabled' ? '（已停用）' : '' }}
    </el-tag>
    <span v-if="selectedEntries.length === 0" class="picker-placeholder">{{ placeholder }}</span>
  </div>
  <UserPickerDialog
    v-model="pickerVisible"
    :title="dialogTitle"
    :selected-ids="selectedIds"
    :multiple="multiple"
    :exclude-ids="excludeIds"
    :testid="`${testid}-picker`"
    @confirm="handleConfirm"
  />
</template>

<style scoped>
.user-picker-trigger {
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

.user-picker-trigger:hover {
  border-color: var(--lc-signal);
}

.user-picker-trigger.is-disabled {
  cursor: not-allowed;
  background: var(--lc-surface-sunken);
  border-color: var(--lc-border);
}

.user-picker-trigger.is-disabled:hover {
  border-color: var(--lc-border);
}

.picker-tag {
  margin: 0;
}

.picker-tag.is-warn {
  background: var(--lc-signal-soft);
  border-color: var(--lc-signal-ring);
  color: var(--lc-signal-text);
}

.picker-placeholder {
  font-size: 13px;
  color: var(--lc-text-muted);
}
</style>
