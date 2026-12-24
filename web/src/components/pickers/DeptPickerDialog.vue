<script setup lang="ts">
import { ref, watch } from 'vue';

/** 部门选择树最小节点结构（兼容完整 DeptTreeNode 与轻量 BasicDeptTreeNode） */
export interface DeptPickerTreeNode {
  id: number;
  name: string;
  children?: DeptPickerTreeNode[];
}

/**
 * 部门树选择弹窗（deptPicker 业务组件 / 用户管理分配部门复用）：
 * 多选时节点带复选框（可独立勾选任意层级节点）；单选时高亮当前节点并点击选择。
 * 弹窗关闭即销毁内容（destroy-on-close），每次打开按 selectedIds 初始化勾选/高亮。
 */
const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    tree: DeptPickerTreeNode[];
    selectedIds?: number[];
    multiple?: boolean;
    title?: string;
    testid?: string;
  }>(),
  {
    selectedIds: () => [],
    multiple: false,
    title: '选择部门',
    testid: 'dept-picker',
  },
);

const emit = defineEmits<{
  (e: 'update:modelValue', visible: boolean): void;
  (e: 'confirm', ids: number[]): void;
}>();

interface TreeInstance {
  getCheckedKeys: () => Array<number | string>;
}

const treeRef = ref<TreeInstance | null>(null);
const selected = ref<number[]>([]);

watch(
  () => props.modelValue,
  (visible) => {
    if (visible) {
      selected.value = [...props.selectedIds];
    }
  },
);

function handleNodeClick(data: DeptPickerTreeNode): void {
  if (!props.multiple) {
    selected.value = [data.id];
  }
}

function close(): void {
  emit('update:modelValue', false);
}

function confirm(): void {
  if (props.multiple) {
    const keys = treeRef.value?.getCheckedKeys() ?? [];
    selected.value = keys.map((key) => Number(key)).filter((id) => Number.isInteger(id) && id > 0);
  }
  emit('confirm', [...selected.value]);
  emit('update:modelValue', false);
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    :title="title"
    width="480px"
    :close-on-click-modal="false"
    append-to-body
    destroy-on-close
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="dept-picker-body" :data-testid="`${testid}-dialog`">
      <el-tree
        ref="treeRef"
        :data="tree"
        node-key="id"
        :props="{ label: 'name', children: 'children' }"
        :default-checked-keys="multiple ? selectedIds : []"
        :current-node-key="!multiple ? (selectedIds[0] ?? undefined) : undefined"
        :show-checkbox="multiple"
        :check-strictly="multiple"
        :check-on-click-node="multiple"
        :highlight-current="!multiple"
        :expand-on-click-node="false"
        default-expand-all
        :data-testid="`${testid}-tree`"
        @node-click="handleNodeClick"
      />
      <p v-if="multiple" class="dept-picker-hint">可勾选多个部门（含上下级任意节点）</p>
    </div>
    <template #footer>
      <el-button size="small" :data-testid="`${testid}-cancel`" @click="close">取消</el-button>
      <el-button size="small" type="primary" :data-testid="`${testid}-confirm`" @click="confirm">确定</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.dept-picker-body {
  max-height: 360px;
  overflow: auto;
  padding: 6px 4px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-lg);
  background: var(--lc-surface);
}

.dept-picker-body :deep(.el-tree) {
  background: transparent;
}

.dept-picker-hint {
  margin: 6px 4px 0;
  font-size: 12px;
  color: var(--lc-text-muted);
}
</style>
