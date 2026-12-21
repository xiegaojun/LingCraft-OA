<script setup lang="ts">
import { reactive, ref } from 'vue';
import FileExplorerPanel from './FileExplorerPanel.vue';
import FileManagePanel from './FileManagePanel.vue';
import type { MenuItem } from '@/types/api';

/**
 * 文件管理页面：在「文件管理」内置菜单的窗口中渲染。
 * 页内固定 2 个不可关闭页签（「文件管理」「资源管理器」），无新增/关闭页签按钮；
 * 两个页签各为独立的文件管理实例（各自维护当前文件夹、列表、工具栏状态与资源管理器的导航历史），默认都在根目录；
 * 任一侧发生数据变更后，另一侧切回时刷新文件夹树与当前列表。
 */
defineProps<{
  menu: MenuItem;
}>();

type FileTabId = 'manage' | 'explorer';

interface FileTabPanelHandle {
  refresh: () => Promise<void> | void;
}

const tabs: ReadonlyArray<{ id: FileTabId; label: string }> = [
  { id: 'manage', label: '文件管理' },
  { id: 'explorer', label: '资源管理器' },
];

const activeTabId = ref<FileTabId>('manage');
const panelRefs = new Map<FileTabId, FileTabPanelHandle>();
const dirtyTabIds = reactive(new Set<FileTabId>());

function setPanelRef(id: FileTabId, instance: unknown): void {
  if (instance) {
    panelRefs.set(id, instance as FileTabPanelHandle);
  } else {
    panelRefs.delete(id);
  }
}

function activateTab(id: FileTabId): void {
  if (activeTabId.value === id) {
    return;
  }
  activeTabId.value = id;
  if (dirtyTabIds.has(id)) {
    dirtyTabIds.delete(id);
    void panelRefs.get(id)?.refresh();
  }
}

function handleMutated(sourceId: FileTabId): void {
  for (const tab of tabs) {
    if (tab.id !== sourceId) {
      dirtyTabIds.add(tab.id);
    }
  }
}
</script>

<template>
  <div class="manage-page file-manage-page" data-testid="file-manage-page">
    <nav class="app-window-tabs file-page-tabs" data-testid="file-page-tabs" role="tablist" aria-label="文件管理页签">
      <button
        v-for="tab in tabs"
        :key="tab.id"
        type="button"
        class="app-window-tab file-page-tab"
        :class="{ 'is-active': tab.id === activeTabId }"
        role="tab"
        :aria-selected="tab.id === activeTabId ? 'true' : 'false'"
        :data-testid="`file-page-tab-${tab.id}`"
        :data-tab-id="tab.id"
        :data-active="tab.id === activeTabId ? 'true' : 'false'"
        @click="activateTab(tab.id)"
      >
        <span class="app-window-tab-label">{{ tab.label }}</span>
      </button>
    </nav>
    <div
      v-for="tab in tabs"
      v-show="tab.id === activeTabId"
      :key="tab.id"
      class="file-tab-panel"
      data-testid="file-tab-panel"
      :data-tab-id="tab.id"
      :data-active="tab.id === activeTabId ? 'true' : 'false'"
      role="tabpanel"
      :aria-label="tab.label"
    >
      <FileManagePanel
        v-if="tab.id === 'manage'"
        :ref="(el) => setPanelRef(tab.id, el)"
        :menu="menu"
        @mutated="handleMutated(tab.id)"
      />
      <FileExplorerPanel
        v-else
        :ref="(el) => setPanelRef(tab.id, el)"
        :menu="menu"
        @mutated="handleMutated(tab.id)"
      />
    </div>
  </div>
</template>

<style scoped>
.file-page-tabs {
  flex: none;
  align-self: flex-start;
  max-width: 100%;
  height: auto;
  padding: 3px;
  overflow: visible;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-lg);
  background: var(--lc-surface);
}

.file-page-tab {
  height: 26px;
  padding: 0 12px;
  background: transparent;
  font-family: inherit;
  cursor: pointer;
}

.file-page-tab.is-active {
  background: var(--lc-bg);
}

.file-tab-panel {
  min-width: 0;
}
</style>
