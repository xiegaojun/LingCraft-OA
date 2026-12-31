<script setup lang="ts">
import { computed, onMounted, provide, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { fetchFiles, searchFiles } from '@/api/files';
import ListPagination from '@/components/ListPagination.vue';
import { useColumnSort, type TableSortHandle } from '@/composables/useColumnSort';
import { usePagedList } from '@/composables/usePagedList';
import FileFolderTree from './FileFolderTree.vue';
import FileOperationDialogs from './FileOperationDialogs.vue';
import FileTypeIcon from './FileTypeIcon.vue';
import { findFolder, folderPathNodes, formatFileSize, openFileDirectLink } from './file-utils';
import { FILE_BROWSER_KEY, useFileBrowser } from './useFileBrowser';
import type { FileFolderNode, FileItem, MenuItem } from '@/types/api';

/**
 * 文件管理单个页签实例的内容面板（页签壳见 FileManageView）：每个实例独立维护文件夹树、当前文件夹、列表与工具栏状态。
 * 左侧文件夹树（系统/业务按日期归档的只读根 + 用户自建文件夹）、右侧面包屑 + 工具栏（上传多选/新建文件夹）+ 文件列表。
 * 文件免登录直链为 /files/<uuid>；「复制访问地址」拼接当前页面 origin；双击文件行在浏览器新标签打开直链；归档文件夹只读（不可改名/移动/删除/上传）。
 * 本实例发生数据变更（上传/文件夹或文件增删改移）后向父级 emit `mutated`，供另一页签切回时刷新。
 */
const props = defineProps<{
  menu: MenuItem;
}>();

const emit = defineEmits<{
  (event: 'mutated'): void;
}>();

const SOURCE_LABELS: Record<string, string> = {
  system: '系统',
  business: '业务',
  file: '文件管理',
};

const selectedFolderId = ref<number | null>(null);
const uploadInputRef = ref<HTMLInputElement | null>(null);

const browser = useFileBrowser(props.menu, {
  onMutated: () => emit('mutated'),
  afterFolderCreated: async (folder) => {
    selectedFolderId.value = folder.id;
    await reloadTree();
    handleReset();
  },
  afterFolderRenamed: async (folder) => {
    selectedFolderId.value = folder.id;
    await reloadTree();
    await load();
  },
  afterFolderMoved: async (folder) => {
    selectedFolderId.value = folder.id;
    await reloadTree();
    await load();
  },
  afterFolderDeleted: async () => {
    selectedFolderId.value = null;
    await reloadTree();
    handleReset();
  },
  afterUploaded: async () => {
    await load();
  },
  afterFileRenamed: async () => {
    await load();
  },
  afterFileMoved: async () => {
    await load();
  },
  afterFileDeleted: async () => {
    await load();
  },
});
provide(FILE_BROWSER_KEY, browser);

const {
  folderTree,
  treeLoading,
  actionError,
  uploading,
  canUploadPerm,
  canCreateFolder,
  canRename,
  canMove,
  canDelete,
} = browser;
const { openCreateFolder, openRenameFolder, openMoveFolder, deleteFolder } = browser;
const { handleCopy, handleDownload, openRenameFile, openMoveFile, deleteFile } = browser;

const selectedFolder = computed(() => findFolder(folderTree.value, selectedFolderId.value));
const breadcrumbNodes = computed(() => folderPathNodes(folderTree.value, selectedFolderId.value));
const selectedIsUserFolder = computed(() => selectedFolder.value?.kind === 'user');
const canUpload = computed(() => selectedIsUserFolder.value);

/** 列表模式：folder 为当前文件夹（含文件夹内关键词过滤），global 为跨文件夹全局搜索结果 */
const searchMode = ref<'folder' | 'global'>('folder');
const isGlobalSearch = computed(() => searchMode.value === 'global');

const tableRef = ref<TableSortHandle | null>(null);
/**
 * 列排序（ADR-0026）：默认 createdAt 倒序（最新在前）；点击列头 asc → desc → 取消回默认；不持久化。
 * 排序变化重置到第 1 页并重新加载（服务端排序）；资源管理器页签网格保留自身排序菜单不受影响。
 */
const {
  sortField,
  sortOrder,
  defaultSort,
  sortOrdersFor,
  handleSortChange: applySortChange,
  restoreDefaultSortIndicator,
} = useColumnSort({
  onChange: () => {
    page.value = 1;
    void load();
  },
});

/** 列头排序变化：更新排序状态并重新加载；取消排序后恢复默认列表头指示器 */
function handleTableSortChange(payload: { prop?: string | null; order?: string | null } | null): void {
  applySortChange(payload);
  if (!payload?.order) {
    restoreDefaultSortIndicator(tableRef.value);
  }
}

const {
  items: files,
  total,
  page,
  pageSize,
  tablePrefs,
  keywordInput,
  keyword,
  loading,
  loadError,
  load,
  search,
  reset,
  handlePageChange,
  handlePageSizeChange,
} = usePagedList<FileItem>(
  (query) =>
    searchMode.value === 'global'
      ? searchFiles({
          page: query.page,
          pageSize: query.pageSize,
          keyword: query.keyword,
          sortField: sortField.value,
          sortOrder: sortOrder.value,
        })
      : fetchFiles({
          page: query.page,
          pageSize: query.pageSize,
          keyword: query.keyword,
          folderId: selectedFolderId.value ?? undefined,
          sortField: sortField.value,
          sortOrder: sortOrder.value,
        }),
  '文件加载失败，请稍后重试',
  { tableKey: 'builtin:file-manage:list' },
);

/** 当前文件夹内搜索（保留原有行为） */
function runFolderSearch(): void {
  searchMode.value = 'folder';
  search();
}

/** 跨文件夹全局搜索：按文件名匹配全部可见文件，表格展示所在文件夹路径 */
function runGlobalSearch(): void {
  searchMode.value = 'global';
  search();
}

/** 重置关键词与搜索模式，回到当前文件夹列表 */
function handleReset(): void {
  searchMode.value = 'folder';
  reset();
}

async function reloadTree(): Promise<void> {
  const tree = await browser.loadTree();
  if (!tree) {
    return;
  }
  if (selectedFolderId.value === null || !findFolder(tree, selectedFolderId.value)) {
    selectedFolderId.value = tree[0]?.id ?? null;
  }
}

onMounted(async () => {
  await reloadTree();
  await load();
});

/** 另一页签操作后切回本页签时刷新：重载文件夹树与当前列表（保留当前选中文件夹、关键词与分页状态） */
async function refresh(): Promise<void> {
  actionError.value = '';
  await reloadTree();
  await load();
}

defineExpose({ refresh });

function handleNodeClick(node: FileFolderNode): void {
  if (selectedFolderId.value === node.id && searchMode.value === 'folder') {
    return;
  }
  selectedFolderId.value = node.id;
  actionError.value = '';
  searchMode.value = 'folder';
  reset();
}

function handleCreateFolder(): void {
  openCreateFolder(selectedIsUserFolder.value ? selectedFolderId.value : null);
}

function handleRenameFolder(): void {
  if (selectedFolder.value) {
    openRenameFolder(selectedFolder.value);
  }
}

function handleMoveFolder(): void {
  if (selectedFolder.value) {
    openMoveFolder(selectedFolder.value);
  }
}

function handleDeleteFolder(): void {
  if (selectedFolder.value) {
    void deleteFolder(selectedFolder.value);
  }
}

function sourceLabel(source: string): string {
  return SOURCE_LABELS[source] ?? source;
}

/** 双击文件行：在浏览器新标签打开文件直链（操作列按钮上的双击不触发，避免误开） */
function handleRowDblClick(row: FileItem, _column: unknown, event: MouseEvent): void {
  const target = event.target as HTMLElement | null;
  if (target?.closest('.row-actions')) {
    return;
  }
  openFileDirectLink(row.url);
}

// ---------- 上传 ----------

function triggerUpload(): void {
  if (!canUpload.value) {
    ElMessage.warning('归档文件夹只读，请选择或新建用户文件夹后上传');
    return;
  }
  actionError.value = '';
  uploadInputRef.value?.click();
}

async function handleUploadChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const picked = Array.from(input.files ?? []);
  input.value = '';
  if (picked.length === 0) {
    return;
  }
  const folderId = selectedIsUserFolder.value ? selectedFolderId.value : null;
  await browser.uploadFiles(picked, folderId, '归档文件夹只读，请选择或新建用户文件夹后上传');
}
</script>

<template>
  <div class="file-panel" data-testid="file-manage-panel">
    <div v-if="actionError" class="manage-error" data-testid="file-action-error">
      <span>{{ actionError }}</span>
    </div>

    <div class="file-manage-body">
      <aside class="file-sidebar">
        <div class="file-sidebar-head">
          <span class="file-sidebar-title">文件夹</span>
          <el-button
            v-if="canCreateFolder"
            size="small"
            text
            type="primary"
            data-testid="file-new-folder-btn"
            @click="handleCreateFolder"
          >
            新建文件夹
          </el-button>
        </div>
        <FileFolderTree
          :data="folderTree"
          :loading="treeLoading"
          :current-id="selectedFolderId"
          @select="handleNodeClick"
        />
        <div v-if="selectedIsUserFolder" class="file-folder-actions">
          <el-button v-if="canRename" size="small" data-testid="file-folder-rename-btn" @click="handleRenameFolder">
            重命名
          </el-button>
          <el-button v-if="canMove" size="small" data-testid="file-folder-move-btn" @click="handleMoveFolder">
            移动
          </el-button>
          <el-button
            v-if="canDelete"
            size="small"
            type="danger"
            plain
            data-testid="file-folder-delete-btn"
            @click="handleDeleteFolder"
          >
            删除
          </el-button>
        </div>
        <p v-else class="file-hint">归档文件夹按日期自动生成，只读不可修改。</p>
      </aside>

      <section class="file-main">
        <nav class="file-breadcrumb" data-testid="file-breadcrumb" aria-label="文件夹路径">
          <template v-for="(node, index) in breadcrumbNodes" :key="node.id">
            <span v-if="index > 0" class="file-breadcrumb-sep" aria-hidden="true">/</span>
            <button
              type="button"
              class="file-breadcrumb-item"
              :class="{ 'is-current': node.id === selectedFolderId }"
              @click="handleNodeClick(node)"
            >
              {{ node.name }}
            </button>
          </template>
          <span v-if="breadcrumbNodes.length === 0" class="file-breadcrumb-empty">全部文件</span>
        </nav>

        <div class="file-toolbar">
          <div class="file-toolbar-left">
            <el-input
              v-model="keywordInput"
              class="file-search"
              placeholder="搜索文件名"
              clearable
              size="small"
              autocomplete="off"
              data-testid="file-search-input"
              @keyup.enter="runFolderSearch"
            />
            <el-button size="small" data-testid="file-search-btn" @click="runFolderSearch">搜索</el-button>
            <el-button size="small" type="primary" plain data-testid="file-global-search-btn" @click="runGlobalSearch">
              全局搜索
            </el-button>
            <el-button size="small" data-testid="file-reset-btn" @click="handleReset">重置</el-button>
          </div>
          <div class="file-toolbar-right">
            <input
              ref="uploadInputRef"
              type="file"
              multiple
              class="file-hidden-input"
              data-testid="file-upload-input"
              @change="handleUploadChange"
            />
            <el-button
              v-if="canUploadPerm"
              type="primary"
              size="small"
              :loading="uploading"
              :disabled="!canUpload"
              :title="canUpload ? undefined : '归档文件夹只读，请选择或新建用户文件夹后上传'"
              data-testid="file-upload-btn"
              @click="triggerUpload"
            >
              上传文件
            </el-button>
          </div>
        </div>

        <div v-if="isGlobalSearch" class="file-global-banner" data-testid="file-global-search-banner">
          <span class="file-global-banner-text">全局搜索「{{ keyword }}」：共 {{ total }} 个文件</span>
          <el-button size="small" link type="primary" data-testid="file-global-exit-btn" @click="handleReset">
            返回当前文件夹
          </el-button>
        </div>

        <p v-if="!canUpload" class="file-hint" data-testid="file-readonly-hint">
          当前为归档文件夹（只读）；上传文件或新建文件夹请在用户文件夹中进行。
        </p>

        <div v-if="loadError" class="manage-error" data-testid="file-load-error">
          <span>{{ loadError }}</span>
          <el-button size="small" type="primary" @click="load">重新加载</el-button>
        </div>

        <template v-else>
          <el-table
            ref="tableRef"
            v-loading="loading"
            :data="files"
            row-key="id"
            :default-sort="defaultSort"
            size="small"
            border
            :empty-text="isGlobalSearch ? '未找到匹配的文件' : '当前文件夹暂无文件'"
            data-testid="file-table"
            @header-dragend="tablePrefs.handleHeaderDragend"
            @sort-change="handleTableSortChange"
            @row-dblclick="handleRowDblClick"
          >
            <el-table-column
              column-key="name"
              prop="name"
              label="名称"
              sortable="custom"
              :sort-orders="sortOrdersFor('name')"
              :width="tablePrefs.columnWidth('name')"
              :min-width="tablePrefs.columnWidth('name') ? undefined : 180"
              show-overflow-tooltip
            >
              <template #default="{ row }">
                <span class="file-name-cell">
                  <FileTypeIcon :name="row.name" :mime="row.mime" :size="20" />
                  <span class="file-name" data-testid="file-name">{{ row.name }}</span>
                </span>
              </template>
            </el-table-column>
            <el-table-column
              v-if="isGlobalSearch"
              column-key="folderPath"
              label="所在文件夹"
              :width="tablePrefs.columnWidth('folderPath')"
              :min-width="tablePrefs.columnWidth('folderPath') ? undefined : 160"
              show-overflow-tooltip
            >
              <template #default="{ row }">
                <span class="file-folder-path" data-testid="file-folder-path">
                  {{ row.folderPath.length > 0 ? row.folderPath.join(' / ') : row.folderName }}
                </span>
              </template>
            </el-table-column>
            <el-table-column
              column-key="size"
              prop="size"
              label="大小"
              sortable="custom"
              :sort-orders="sortOrdersFor('size')"
              :width="tablePrefs.columnWidth('size') ?? 96"
              align="right"
            >
              <template #default="{ row }">{{ formatFileSize(row.size) }}</template>
            </el-table-column>
            <el-table-column
              column-key="mime"
              prop="mime"
              label="类型"
              sortable="custom"
              :sort-orders="sortOrdersFor('mime')"
              :width="tablePrefs.columnWidth('mime')"
              :min-width="tablePrefs.columnWidth('mime') ? undefined : 120"
              show-overflow-tooltip
            >
              <template #default="{ row }">
                <span class="file-mime">{{ row.mime }}</span>
              </template>
            </el-table-column>
            <el-table-column
              column-key="source"
              prop="source"
              label="来源"
              sortable="custom"
              :sort-orders="sortOrdersFor('source')"
              :width="tablePrefs.columnWidth('source') ?? 92"
              align="center"
            >
              <template #default="{ row }">
                <el-tag size="small" type="info">{{ sourceLabel(row.source) }}</el-tag>
              </template>
            </el-table-column>
            <el-table-column
              column-key="uploader"
              label="上传人"
              :width="tablePrefs.columnWidth('uploader')"
              :min-width="tablePrefs.columnWidth('uploader') ? undefined : 96"
              show-overflow-tooltip
            >
              <template #default="{ row }">{{ row.uploaderName ?? '—' }}</template>
            </el-table-column>
            <el-table-column
              column-key="createdAt"
              prop="createdAt"
              label="时间"
              sortable="custom"
              :sort-orders="sortOrdersFor('createdAt')"
              :width="tablePrefs.columnWidth('createdAt') ?? 152"
              show-overflow-tooltip
            >
              <template #default="{ row }">{{ row.createdAt ?? '—' }}</template>
            </el-table-column>
            <el-table-column label="操作" width="300" align="center" fixed="right">
              <template #default="{ row }">
                <div class="row-actions">
                  <el-button size="small" link type="primary" data-testid="file-copy-btn" @click="handleCopy(row)">
                    复制访问地址
                  </el-button>
                  <el-button
                    size="small"
                    link
                    type="primary"
                    data-testid="file-download-btn"
                    @click="handleDownload(row)"
                  >
                    下载
                  </el-button>
                  <el-button
                    v-if="canRename"
                    size="small"
                    link
                    type="primary"
                    data-testid="file-rename-btn"
                    @click="openRenameFile(row)"
                  >
                    重命名
                  </el-button>
                  <el-button
                    v-if="canMove"
                    size="small"
                    link
                    type="primary"
                    data-testid="file-move-btn"
                    @click="openMoveFile(row)"
                  >
                    移动
                  </el-button>
                  <el-button
                    v-if="canDelete"
                    size="small"
                    link
                    type="danger"
                    data-testid="file-delete-btn"
                    @click="deleteFile(row)"
                  >
                    删除
                  </el-button>
                </div>
              </template>
            </el-table-column>
          </el-table>
          <footer class="list-footer">
            <span class="file-total">共 {{ total }} 个文件</span>
            <ListPagination
              :page="page"
              :page-size="pageSize"
              :total="total"
              testid="file"
              @page-change="handlePageChange"
              @size-change="handlePageSizeChange"
            />
          </footer>
        </template>
      </section>
    </div>

    <FileOperationDialogs />
  </div>
</template>

<style scoped>
.file-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  user-select: text;
}

.file-manage-body {
  display: grid;
  grid-template-columns: 236px minmax(0, 1fr);
  gap: 12px;
  align-items: start;
}

.file-sidebar {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 8px 10px 10px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-lg);
  background: var(--lc-surface);
}

.file-sidebar-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.file-sidebar-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--lc-text);
}

.file-folder-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.file-main {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.file-breadcrumb {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  min-height: 22px;
  font-size: 13px;
}

.file-breadcrumb-item {
  padding: 0 2px;
  border: none;
  background: transparent;
  color: var(--lc-text-3);
  font-size: 13px;
  cursor: pointer;
}

.file-breadcrumb-item:hover {
  color: var(--lc-text);
}

.file-breadcrumb-item.is-current {
  color: var(--lc-text);
  font-weight: 600;
}

.file-breadcrumb-sep {
  color: var(--lc-text-faint);
}

.file-breadcrumb-empty {
  color: var(--lc-text-muted);
}

.file-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.file-toolbar-left,
.file-toolbar-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.file-search {
  width: 220px;
}

.file-global-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-lg);
  background: var(--lc-surface);
  font-size: 12px;
  color: var(--lc-text-2);
}

.file-global-banner-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-folder-path {
  color: var(--lc-text-3);
}

.file-hidden-input {
  display: none;
}

.file-hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--lc-text-muted);
}

.file-name-cell {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.file-name {
  font-weight: 600;
  color: var(--lc-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-mime {
  color: var(--lc-text-3);
}

.file-total {
  font-size: 13px;
  color: var(--lc-text-3);
}
</style>
