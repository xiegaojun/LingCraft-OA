<script setup lang="ts">
import { ref } from 'vue';
import type { MenuItem } from '@/types/api';
import RecycleRecordsPanel from './RecycleRecordsPanel.vue';
import RecycleFilesPanel from './RecycleFilesPanel.vue';
import RecycleBuiltinPanel from './RecycleBuiltinPanel.vue';

/**
 * 回收站页面：在「回收站」内置菜单（code recycle-bin）的窗口中渲染。
 * 三个页签：「数据」（当前账号删除的表单业务记录，含草稿，按删除人隔离）、
 * 「文件」（全部已删除文件，内置应用数据）与「内置应用」（内置应用删除的实体，内置应用数据）；
 * 切换页签时刷新对应列表；彻底恢复/删除后另一页签数据不受影响，仅当前页签刷新。
 */
defineProps<{
  menu: MenuItem;
}>();

type RecycleTabId = 'records' | 'files' | 'builtin';

interface RecyclePanelHandle {
  refresh: () => Promise<void> | void;
}

const tabs: ReadonlyArray<{ id: RecycleTabId; label: string }> = [
  { id: 'records', label: '数据' },
  { id: 'files', label: '文件' },
  { id: 'builtin', label: '内置应用' },
];

const activeTabId = ref<RecycleTabId>('records');
const recordsPanelRef = ref<RecyclePanelHandle | null>(null);
const filesPanelRef = ref<RecyclePanelHandle | null>(null);
const builtinPanelRef = ref<RecyclePanelHandle | null>(null);

function activateTab(id: RecycleTabId): void {
  if (activeTabId.value === id) {
    return;
  }
  activeTabId.value = id;
  const panelRef =
    id === 'records' ? recordsPanelRef.value : id === 'files' ? filesPanelRef.value : builtinPanelRef.value;
  void panelRef?.refresh();
}
</script>

<template>
  <div class="manage-page recycle-page" data-testid="recycle-page">
    <nav
      class="app-window-tabs recycle-page-tabs"
      data-testid="recycle-page-tabs"
      role="tablist"
      aria-label="回收站页签"
    >
      <button
        v-for="tab in tabs"
        :key="tab.id"
        type="button"
        class="app-window-tab recycle-page-tab"
        :class="{ 'is-active': tab.id === activeTabId }"
        role="tab"
        :aria-selected="tab.id === activeTabId ? 'true' : 'false'"
        :data-testid="`recycle-tab-${tab.id}`"
        :data-tab-id="tab.id"
        :data-active="tab.id === activeTabId ? 'true' : 'false'"
        @click="activateTab(tab.id)"
      >
        <span class="app-window-tab-label">{{ tab.label }}</span>
      </button>
    </nav>
    <div
      v-show="activeTabId === 'records'"
      class="recycle-tab-panel"
      data-testid="recycle-panel-records"
      :data-active="activeTabId === 'records' ? 'true' : 'false'"
      role="tabpanel"
      aria-label="数据"
    >
      <RecycleRecordsPanel ref="recordsPanelRef" :menu="menu" />
    </div>
    <div
      v-show="activeTabId === 'files'"
      class="recycle-tab-panel"
      data-testid="recycle-panel-files"
      :data-active="activeTabId === 'files' ? 'true' : 'false'"
      role="tabpanel"
      aria-label="文件"
    >
      <RecycleFilesPanel ref="filesPanelRef" :menu="menu" />
    </div>
    <div
      v-show="activeTabId === 'builtin'"
      class="recycle-tab-panel"
      data-testid="recycle-panel-builtin"
      :data-active="activeTabId === 'builtin' ? 'true' : 'false'"
      role="tabpanel"
      aria-label="内置应用"
    >
      <RecycleBuiltinPanel ref="builtinPanelRef" :menu="menu" />
    </div>
  </div>
</template>

<style scoped>
.recycle-page-tabs {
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

.recycle-page-tab {
  height: 26px;
  padding: 0 12px;
  background: transparent;
  font-family: inherit;
  cursor: pointer;
}

.recycle-page-tab.is-active {
  background: var(--lc-bg);
}

.recycle-tab-panel {
  min-width: 0;
}
</style>
