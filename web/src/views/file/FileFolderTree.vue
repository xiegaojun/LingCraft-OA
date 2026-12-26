<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { ElTree } from 'element-plus';
import FileTypeIcon from './FileTypeIcon.vue';
import type { FileFolderNode } from '@/types/api';

/**
 * 文件管理左侧文件夹树（文件管理 / 资源管理器两个页签共用）：
 * 只读归档根（系统文件/业务文件，带「只读」标记）与用户自建文件夹；选中态跟随 currentId。
 */
const props = defineProps<{
  data: FileFolderNode[];
  loading: boolean;
  currentId: number | null;
}>();

const emit = defineEmits<{
  (event: 'select', node: FileFolderNode): void;
}>();

const treeRef = ref<InstanceType<typeof ElTree> | null>(null);

function syncCurrentKey(): void {
  treeRef.value?.setCurrentKey(props.currentId);
}

watch(
  () => [props.currentId, props.data] as const,
  async () => {
    await nextTick();
    syncCurrentKey();
  },
);

function nodeClick(data: unknown): void {
  emit('select', data as FileFolderNode);
}
</script>

<template>
  <div v-loading="props.loading" class="file-tree-wrap">
    <el-tree
      ref="treeRef"
      class="file-tree"
      :data="props.data"
      node-key="id"
      :props="{ label: 'name', children: 'children' }"
      default-expand-all
      highlight-current
      :expand-on-click-node="false"
      data-testid="file-tree"
      @node-click="nodeClick"
    >
      <template #default="{ data }">
        <span
          class="file-tree-node"
          data-testid="file-folder-node"
          :data-folder-id="data.id"
          :data-folder-name="data.name"
          :data-folder-kind="data.kind"
        >
          <FileTypeIcon kind="folder" :size="16" />
          <span class="file-tree-node-name">{{ data.name }}</span>
          <span v-if="data.readonly" class="file-tree-node-tag">只读</span>
        </span>
      </template>
    </el-tree>
  </div>
</template>

<style scoped>
.file-tree-wrap {
  min-height: 120px;
}

.file-tree :deep(.el-tree-node__content) {
  height: 30px;
  border-radius: var(--lc-radius-sm);
}

.file-tree-node {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: 13px;
  color: var(--lc-text-2);
}

.file-tree-node-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-tree-node-tag {
  flex: none;
  padding: 0 4px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-sm);
  font-size: 10px;
  line-height: 16px;
  color: var(--lc-text-muted);
}
</style>
