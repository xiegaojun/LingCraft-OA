<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { ArrowRight } from '@element-plus/icons-vue';
import PickerShell from './PickerShell.vue';

/** 部门选择树最小节点结构（兼容完整 DeptTreeNode 与轻量 BasicDeptTreeNode） */
export interface DeptPickerTreeNode {
  id: number;
  name: string;
  children?: DeptPickerTreeNode[];
  /** 直属用户数（完整 DeptTreeNode 才有；轻量树不展示人数） */
  userCount?: number;
}

/**
 * 全局部门树选择弹窗（票 #77 共壳升级，外观对齐 picker.html 部门模式）：
 * 无文件夹图标的干净文字节点（缩进 + 展开箭头引导层级），默认单选可配多选；
 * 多选时父子节点独立勾选（checkStrictly 语义），搜索保留父级路径，支持全部展开/收起；
 * 已选区标签可单删/清空；confirm 载荷为有序部门 id 数组（单选时最多一个），取消不触发 confirm。
 */
const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    tree: DeptPickerTreeNode[];
    selectedIds?: number[];
    multiple?: boolean;
    title?: string;
    testid?: string;
    confirmLoading?: boolean;
  }>(),
  {
    selectedIds: () => [],
    multiple: false,
    title: '选择部门',
    testid: 'dept-picker',
    confirmLoading: false,
  },
);

const emit = defineEmits<{
  (e: 'update:modelValue', visible: boolean): void;
  (e: 'confirm', ids: number[]): void;
}>();

interface FlatNode {
  node: DeptPickerTreeNode;
  level: number;
  /** 中间祖先路径（不含根与自身，level>=2 才展示） */
  path: string;
  hasChildren: boolean;
}

const keyword = ref('');
const selected = ref<number[]>([]);
const collapsed = ref<Set<number>>(new Set());
const feedbackOverride = ref<string | null>(null);

/** 全量节点索引（id → 节点/层级/路径），与搜索过滤无关 */
const nodeIndex = computed(() => {
  const index = new Map<number, FlatNode>();
  const walk = (nodes: DeptPickerTreeNode[], level: number, ancestors: string[]): void => {
    for (const node of nodes) {
      const children = node.children ?? [];
      index.set(node.id, {
        node,
        level,
        path: level >= 2 ? ancestors.slice(1).join(' / ') : '',
        hasChildren: children.length > 0,
      });
      walk(children, level + 1, [...ancestors, node.name]);
    }
  };
  walk(props.tree, 0, []);
  return index;
});

const parentIds = computed(() =>
  [...nodeIndex.value.values()].filter((item) => item.hasChildren).map((item) => item.node.id),
);

const selectedItems = computed(() =>
  selected.value
    .map((id) => nodeIndex.value.get(id))
    .filter((item): item is FlatNode => Boolean(item))
    .map((item) => ({ id: item.node.id, name: item.node.name })),
);

const feedbackText = computed(
  () => feedbackOverride.value ?? `已选 ${selected.value.length} 个 · 勾选状态在展开/收起后保留`,
);

watch(
  () => props.modelValue,
  (visible) => {
    if (visible) {
      keyword.value = '';
      selected.value = [...props.selectedIds];
      collapsed.value = new Set();
      feedbackOverride.value = null;
    }
  },
);

function subtreeMatches(node: DeptPickerTreeNode, text: string): boolean {
  if (!text || node.name.toLowerCase().includes(text)) return true;
  return (node.children ?? []).some((child) => subtreeMatches(child, text));
}

/** 可见行：搜索时保留匹配节点的父级路径并强制展开；无搜索时按 collapsed 收起 */
const visibleRows = computed<FlatNode[]>(() => {
  const text = keyword.value.trim().toLowerCase();
  const rows: FlatNode[] = [];
  const walk = (nodes: DeptPickerTreeNode[], level: number): void => {
    for (const node of nodes) {
      if (!subtreeMatches(node, text)) continue;
      const item = nodeIndex.value.get(node.id);
      if (item) rows.push(item);
      const children = node.children ?? [];
      const isCollapsed = !text && collapsed.value.has(node.id);
      if (children.length > 0 && !isCollapsed) walk(children, level + 1);
    }
  };
  walk(props.tree, 0);
  return rows;
});

function isSelected(id: number): boolean {
  return selected.value.includes(id);
}

function toggleNode(id: number): void {
  if (props.multiple) {
    selected.value = isSelected(id) ? selected.value.filter((item) => item !== id) : [...selected.value, id];
  } else {
    selected.value = [id];
  }
  const name = nodeIndex.value.get(id)?.node.name ?? `#${id}`;
  feedbackOverride.value = `已${isSelected(id) ? '勾选' : '取消'}部门「${name}」`;
}

function toggleCollapse(id: number): void {
  const next = new Set(collapsed.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  collapsed.value = next;
}

function expandAll(): void {
  collapsed.value = new Set();
  feedbackOverride.value = '已展开全部组织节点';
}

function collapseAll(): void {
  collapsed.value = new Set(parentIds.value);
  feedbackOverride.value = '已收起全部下级部门';
}

function handleInput(value: string): void {
  keyword.value = value;
}

function handleSearch(value: string): void {
  keyword.value = value;
  feedbackOverride.value = value ? `已按「${value}」筛选部门（保留父级路径）` : '已展示全部部门';
}

function handleReset(): void {
  keyword.value = '';
  feedbackOverride.value = '已重置搜索条件（保留已选结果）';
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
    :subtitle="multiple ? '组织树多选 · 勾选上下级互不强制联动' : '组织树单选 · 点击选择唯一部门'"
    mode="dept"
    :multiple="multiple"
    :testid="testid"
    :selected-items="selectedItems"
    unit="个"
    noun="部门"
    :feedback="feedbackText"
    :confirm-loading="confirmLoading"
    search-placeholder="搜索部门名称（回车筛选）"
    @update:model-value="emit('update:modelValue', $event)"
    @input="handleInput"
    @search="handleSearch"
    @reset="handleReset"
    @remove-selected="removeSelected"
    @clear-selected="clearSelected"
    @confirm="confirm"
  >
    <template #toolbar-meta>
      <el-button size="small" :data-testid="`${testid}-expand-all`" @click="expandAll">全部展开</el-button>
      <el-button size="small" :data-testid="`${testid}-collapse-all`" @click="collapseAll">全部收起</el-button>
    </template>

    <div class="tree-box" role="tree" aria-label="部门选择树" :data-testid="`${testid}-tree`">
      <div
        v-for="item in visibleRows"
        :key="item.node.id"
        class="dept-tree-row"
        :class="{ 'is-checked': isSelected(item.node.id) }"
        :data-testid="`${testid}-node-${item.node.id}`"
        :style="{ paddingLeft: `${10 + item.level * 24}px` }"
        @click="toggleNode(item.node.id)"
      >
        <button
          type="button"
          class="tree-caret"
          :class="{ leaf: !item.hasChildren, 'is-collapsed': collapsed.has(item.node.id) }"
          :aria-label="`${collapsed.has(item.node.id) ? '展开' : '收起'} ${item.node.name}`"
          :tabindex="item.hasChildren ? 0 : -1"
          @click.stop="toggleCollapse(item.node.id)"
        >
          <el-icon :size="12"><ArrowRight /></el-icon>
        </button>
        <el-checkbox
          v-if="multiple"
          :model-value="isSelected(item.node.id)"
          :aria-label="`勾选 ${item.node.name}`"
          @click.stop
          @change="toggleNode(item.node.id)"
        />
        <el-radio
          v-else
          :model-value="selected[0] ?? null"
          :value="item.node.id"
          :aria-label="`选择 ${item.node.name}`"
          @click.stop="toggleNode(item.node.id)"
        />
        <span class="tree-name">{{ item.node.name }}</span>
        <span v-if="item.path" class="tree-path">{{ item.path }}</span>
        <span v-if="typeof item.node.userCount === 'number'" class="tree-count">{{ item.node.userCount }} 人</span>
      </div>
      <div v-if="visibleRows.length === 0" class="tree-empty" :data-testid="`${testid}-empty`">
        未找到匹配「{{ keyword.trim() }}」的部门
      </div>
    </div>
    <div class="tree-foot">
      <span>{{
        multiple ? '可独立勾选任意层级（checkStrictly）· 点击行切换勾选' : '单选模式 · 点击行选择唯一部门'
      }}</span>
      <span>树内共 {{ nodeIndex.size }} 个节点</span>
    </div>
  </PickerShell>
</template>

<style scoped>
.tree-box {
  border: 1px solid var(--lc-border);
  border-radius: 8px;
  background: var(--lc-surface);
  height: 380px;
  overflow: auto;
}

.dept-tree-row {
  height: 38px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding-right: 14px;
  border-bottom: 1px solid var(--lc-border);
  font-size: 12.5px;
  color: var(--lc-text-2);
  cursor: pointer;
  user-select: none;
  box-sizing: border-box;
}

.dept-tree-row:hover {
  background: var(--lc-hover-overlay);
}

.dept-tree-row.is-checked {
  background: var(--lc-signal-soft);
}

.tree-caret {
  width: 22px;
  height: 24px;
  border: 0;
  background: transparent;
  color: var(--lc-text-3);
  display: grid;
  place-items: center;
  flex: none;
  padding: 0;
  border-radius: 4px;
  cursor: pointer;
  transform: rotate(90deg);
  transition: transform 0.15s ease;
}

.tree-caret:hover {
  background: var(--lc-border);
  color: var(--lc-text);
}

.tree-caret.is-collapsed {
  transform: rotate(0deg);
}

.tree-caret.leaf {
  visibility: hidden;
}

.tree-name {
  color: var(--lc-text);
  font-weight: 500;
  white-space: nowrap;
}

.tree-path {
  color: var(--lc-text-3);
  font-size: 11px;
  margin-left: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tree-count {
  margin-left: auto;
  font-size: 11px;
  color: var(--lc-text-3);
  font-family: ui-monospace, 'SFMono-Regular', Consolas, 'Liberation Mono', monospace;
}

.tree-empty {
  padding: 60px 20px;
  text-align: center;
  color: var(--lc-text-3);
  font-size: 12px;
}

.tree-foot {
  display: flex;
  justify-content: space-between;
  font-size: 11.5px;
  color: var(--lc-text-3);
  padding-top: 2px;
}
</style>
