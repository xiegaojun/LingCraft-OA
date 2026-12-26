<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, provide, ref, type Component } from 'vue';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  Box,
  Document,
  Files,
  Film,
  Folder,
  Headset,
  Picture,
  Top,
} from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';
import { fetchFiles, searchFiles } from '@/api/files';
import ListPagination from '@/components/ListPagination.vue';
import { usePagedList } from '@/composables/usePagedList';
import FileFolderTree from './FileFolderTree.vue';
import FileImagePreviewDialog from './FileImagePreviewDialog.vue';
import FileOperationDialogs from './FileOperationDialogs.vue';
import { findFolder, folderPathNodes } from './file-utils';
import { FILE_BROWSER_KEY, useFileBrowser } from './useFileBrowser';
import type { FileFolderNode, FileItem, MenuItem } from '@/types/api';

/**
 * 文件管理「资源管理器」页签（Windows 资源管理器风格大图标网格）：
 * 顶部导航（后退/前进/上一级 + 面包屑地址栏 + 搜索框复用全局搜索）+ 左侧文件夹树导航窗格 + 主区域大图标网格
 * （文件夹优先于文件、文件夹图标在上/文件类型图标与名称在下，双击文件夹进入）。
 * 独立维护当前目录（虚拟根「根目录」+ 树节点）与导航历史；操作与「文件管理」页签一致（上传/新建文件夹/
 * 重命名/移动/删除/复制访问地址/下载/排序/全局搜索），数据经 useFileBrowser 共享。
 */
const props = defineProps<{
  menu: MenuItem;
}>();

const emit = defineEmits<{
  (event: 'mutated'): void;
}>();

type ExplorerSort = 'name' | 'date' | 'size';

const SORT_OPTIONS: ReadonlyArray<{ value: ExplorerSort; label: string }> = [
  { value: 'name', label: '名称' },
  { value: 'date', label: '修改日期' },
  { value: 'size', label: '大小' },
];

type FileIconKind = 'image' | 'video' | 'audio' | 'pdf' | 'archive' | 'text' | 'other';

interface FileIconMeta {
  kind: FileIconKind;
  icon: Component;
}

type ExplorerSelection = { type: 'folder'; folder: FileFolderNode } | { type: 'file'; file: FileItem } | null;

type ContextTarget = { type: 'blank' } | { type: 'folder'; folder: FileFolderNode } | { type: 'file'; file: FileItem };

interface ExplorerContextMenu {
  x: number;
  y: number;
  target: ContextTarget;
  sortOpen: boolean;
}

const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif', 'svg', 'ico'];

/** 图片文件判定：MIME 以 image/ 开头优先，其次按扩展名 */
function isImageFile(file: FileItem): boolean {
  const mime = (file.mime || '').toLowerCase();
  const ext = file.name.toLowerCase().split('.').pop() ?? '';
  return mime.startsWith('image/') || IMAGE_EXTENSIONS.includes(ext);
}

function fileIconMeta(file: FileItem): FileIconMeta {
  const mime = file.mime.toLowerCase();
  const ext = file.name.toLowerCase().split('.').pop() ?? '';
  if (mime.startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'ico'].includes(ext)) {
    return { kind: 'image', icon: Picture };
  }
  if (mime.startsWith('video/') || ['mp4', 'avi', 'mov', 'mkv', 'wmv', 'flv', 'webm'].includes(ext)) {
    return { kind: 'video', icon: Film };
  }
  if (mime.startsWith('audio/') || ['mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a'].includes(ext)) {
    return { kind: 'audio', icon: Headset };
  }
  if (mime === 'application/pdf' || ext === 'pdf') {
    return { kind: 'pdf', icon: Document };
  }
  if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext) || mime.includes('zip') || mime.includes('compressed')) {
    return { kind: 'archive', icon: Box };
  }
  if (
    mime.startsWith('text/') ||
    ['txt', 'md', 'csv', 'json', 'xml', 'log', 'js', 'ts', 'vue', 'html', 'css'].includes(ext)
  ) {
    return { kind: 'text', icon: Document };
  }
  return { kind: 'other', icon: Files };
}

/** 当前目录：null 为虚拟根「根目录」，其余为文件夹树节点 */
const currentDirId = ref<number | null>(null);
const historyStack = ref<Array<number | null>>([null]);
const historyIndex = ref(0);
const searchMode = ref<'folder' | 'global'>('folder');
const sortMode = ref<ExplorerSort>('date');
const selection = ref<ExplorerSelection>(null);
const uploadInputRef = ref<HTMLInputElement | null>(null);
const contextMenu = ref<ExplorerContextMenu | null>(null);
/** 缩略图加载失败的文件 id（回退显示原类型图标） */
const failedThumbIds = ref<Set<number>>(new Set());
const previewVisible = ref(false);
const previewFileId = ref<number | null>(null);

const contextMenuStyle = computed(() => {
  const menu = contextMenu.value;
  if (!menu) {
    return {};
  }
  const width = 212;
  const height = 320;
  const left = Math.max(8, Math.min(menu.x, window.innerWidth - width - 8));
  const top = Math.max(8, Math.min(menu.y, window.innerHeight - height - 8));
  return { left: `${left}px`, top: `${top}px` };
});

const canGoBack = computed(() => historyIndex.value > 0);
const canGoForward = computed(() => historyIndex.value < historyStack.value.length - 1);
const canGoUp = computed(() => currentDirId.value !== null);

const browser = useFileBrowser(props.menu, {
  onMutated: () => emit('mutated'),
  afterFolderCreated: async (folder) => {
    if (folder.parentId !== currentDirId.value) {
      applyCurrentDir(folder.parentId, 'push');
    }
    await reloadTree();
    await loadFolderView();
    const node = findFolder(folderTree.value, folder.id);
    selection.value = node ? { type: 'folder', folder: node } : null;
  },
  afterFolderRenamed: async (folder) => {
    await reloadTree();
    await load();
    const node = findFolder(folderTree.value, folder.id);
    if (node && selection.value?.type === 'folder' && selection.value.folder.id === node.id) {
      selection.value = { type: 'folder', folder: node };
    }
  },
  afterFolderMoved: async () => {
    await reloadTree();
    await load();
    pruneSelection();
  },
  afterFolderDeleted: async () => {
    await reloadTree();
    await load();
    pruneSelection();
  },
  afterUploaded: async () => {
    await load();
    pruneSelection();
  },
  afterFileRenamed: async () => {
    await load();
    pruneSelection();
  },
  afterFileMoved: async () => {
    await load();
    pruneSelection();
  },
  afterFileDeleted: async () => {
    await load();
    pruneSelection();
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

const currentDir = computed(() => findFolder(folderTree.value, currentDirId.value));
const breadcrumbNodes = computed(() => folderPathNodes(folderTree.value, currentDirId.value));
const isGlobalSearch = computed(() => searchMode.value === 'global');
const isArchiveDir = computed(() => currentDir.value?.readonly === true);
const canUploadHere = computed(() => currentDir.value?.kind === 'user');
const uploadHint = computed(() =>
  currentDir.value?.readonly ? '归档文件夹只读，请选择或新建用户文件夹后上传' : '请先进入用户文件夹后上传',
);

/** 当前目录的子文件夹：虚拟根展示全部顶级节点（归档根 + 根级用户文件夹）；全局搜索时隐藏 */
const childFolders = computed<FileFolderNode[]>(() => {
  if (isGlobalSearch.value) {
    return [];
  }
  if (currentDirId.value === null) {
    return folderTree.value;
  }
  return currentDir.value?.children ?? [];
});

/** 网格文件夹排序：按名称升序（中文拼音）；按修改日期/大小时保持文件夹树顺序（文件夹始终在文件之前） */
const visibleFolders = computed<FileFolderNode[]>(() => {
  const list = [...childFolders.value];
  if (sortMode.value === 'name') {
    list.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN') || a.id - b.id);
  }
  return list;
});

const {
  items: files,
  total,
  page,
  pageSize,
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
  (query) => {
    if (searchMode.value === 'global') {
      return searchFiles({
        page: query.page,
        pageSize: query.pageSize,
        keyword: query.keyword,
        sort: sortMode.value,
      });
    }
    if (currentDirId.value === null) {
      // 虚拟根「根目录」：展示根目录文件（原文件夹被删除后经回收站恢复的文件，folderId 为空）
      return fetchFiles({
        page: query.page,
        pageSize: query.pageSize,
        keyword: query.keyword,
        folderId: 'root',
        sort: sortMode.value,
      });
    }
    return fetchFiles({
      page: query.page,
      pageSize: query.pageSize,
      keyword: query.keyword,
      folderId: currentDirId.value,
      sort: sortMode.value,
    });
  },
  '文件加载失败，请稍后重试',
  { initialPageSize: 50, tableKey: 'builtin:file-manage:explorer' },
);

const fileEntries = computed(() => files.value.map((file) => ({ file, icon: fileIconMeta(file) })));
/** 当前页已加载图片列表（供大图预览上一张/下一张导航） */
const previewImages = computed(() => files.value.filter(isImageFile));

const selectedFile = computed(() => (selection.value?.type === 'file' ? selection.value.file : null));
const selectedFolderItem = computed(() => (selection.value?.type === 'folder' ? selection.value.folder : null));
const canRenameSelected = computed(() => {
  if (selectedFile.value) {
    return canRename.value;
  }
  return selectedFolderItem.value?.kind === 'user' && canRename.value;
});
const canMoveSelected = computed(() => {
  if (selectedFile.value) {
    return canMove.value;
  }
  return selectedFolderItem.value?.kind === 'user' && canMove.value;
});
const canDeleteSelected = computed(() => {
  if (selectedFile.value) {
    return canDelete.value;
  }
  return selectedFolderItem.value?.kind === 'user' && canDelete.value;
});

const totalText = computed(() =>
  isGlobalSearch.value
    ? `共 ${total.value} 个文件`
    : `共 ${visibleFolders.value.length} 个文件夹，${total.value} 个文件`,
);
const sortLabel = computed(() => SORT_OPTIONS.find((option) => option.value === sortMode.value)?.label ?? '修改日期');
const emptyText = computed(() => {
  if (isGlobalSearch.value) {
    return '未找到匹配的文件';
  }
  return currentDirId.value === null ? '暂无文件夹' : '当前文件夹为空';
});

function isFolderSelected(folder: FileFolderNode): boolean {
  return selection.value?.type === 'folder' && selection.value.folder.id === folder.id;
}

function isFileSelected(file: FileItem): boolean {
  return selection.value?.type === 'file' && selection.value.file.id === file.id;
}

function selectFolder(folder: FileFolderNode): void {
  selection.value = { type: 'folder', folder };
}

function selectFile(file: FileItem): void {
  selection.value = { type: 'file', file };
}

function handleThumbError(fileId: number): void {
  failedThumbIds.value = new Set(failedThumbIds.value).add(fileId);
}

function openImagePreview(file: FileItem): void {
  if (!isImageFile(file)) {
    return;
  }
  closeContextMenu();
  previewFileId.value = file.id;
  previewVisible.value = true;
}

function handleFileDblClick(file: FileItem): void {
  if (isImageFile(file)) {
    openImagePreview(file);
  }
}

function clearSelection(): void {
  selection.value = null;
}

function pruneSelection(): void {
  const current = selection.value;
  if (!current) {
    return;
  }
  if (current.type === 'folder') {
    if (isGlobalSearch.value || !visibleFolders.value.some((folder) => folder.id === current.folder.id)) {
      selection.value = null;
    }
  } else if (!files.value.some((file) => file.id === current.file.id)) {
    selection.value = null;
  }
}

// ---------- 树与导航 ----------

async function reloadTree(): Promise<void> {
  const tree = await browser.loadTree();
  if (!tree) {
    return;
  }
  if (currentDirId.value !== null && !findFolder(tree, currentDirId.value)) {
    currentDirId.value = null;
    historyStack.value = [null];
    historyIndex.value = 0;
  }
}

/** 切换当前目录并写入/截断历史（不改搜索态；调用方随后负责加载） */
function applyCurrentDir(id: number | null, mode: 'push' | 'none'): void {
  if (mode === 'push' && historyStack.value[historyIndex.value] !== id) {
    historyStack.value = [...historyStack.value.slice(0, historyIndex.value + 1), id];
    historyIndex.value = historyStack.value.length - 1;
  }
  currentDirId.value = id;
  selection.value = null;
}

/** 回到文件夹模式（清空搜索关键词与页码）并加载当前目录 */
async function loadFolderView(): Promise<void> {
  searchMode.value = 'folder';
  keywordInput.value = '';
  keyword.value = '';
  page.value = 1;
  await load();
}

function navigateTo(id: number | null): void {
  applyCurrentDir(id, 'push');
  searchMode.value = 'folder';
  keywordInput.value = '';
  keyword.value = '';
  page.value = 1;
  void load();
}

function applyHistoryEntry(id: number | null): void {
  currentDirId.value = id;
  selection.value = null;
  searchMode.value = 'folder';
  keywordInput.value = '';
  keyword.value = '';
  page.value = 1;
  void load();
}

function goBack(): void {
  if (!canGoBack.value) {
    return;
  }
  historyIndex.value -= 1;
  applyHistoryEntry(historyStack.value[historyIndex.value]);
}

function goForward(): void {
  if (!canGoForward.value) {
    return;
  }
  historyIndex.value += 1;
  applyHistoryEntry(historyStack.value[historyIndex.value]);
}

function goUp(): void {
  const current = currentDir.value;
  if (!current) {
    return;
  }
  navigateTo(current.parentId);
}

function handleRootClick(): void {
  if (currentDirId.value === null && searchMode.value === 'folder') {
    return;
  }
  navigateTo(null);
}

function handleCrumbClick(node: FileFolderNode): void {
  if (node.id === currentDirId.value && searchMode.value === 'folder') {
    return;
  }
  navigateTo(node.id);
}

function handleTreeSelect(node: FileFolderNode): void {
  if (node.id === currentDirId.value && searchMode.value === 'folder') {
    return;
  }
  navigateTo(node.id);
}

function enterFolder(folder: FileFolderNode): void {
  navigateTo(folder.id);
}

// ---------- 搜索 ----------

function runGlobalSearch(): void {
  searchMode.value = 'global';
  selection.value = null;
  search();
}

function exitSearch(): void {
  searchMode.value = 'folder';
  selection.value = null;
  reset();
}

function handleSearchClear(): void {
  if (isGlobalSearch.value) {
    exitSearch();
  }
}

function setSort(command: string | number | object): void {
  if (command !== 'name' && command !== 'date' && command !== 'size') {
    return;
  }
  if (sortMode.value === command) {
    return;
  }
  sortMode.value = command;
  selection.value = null;
  page.value = 1;
  void load();
}

// ---------- 右键菜单 ----------

function closeContextMenu(): void {
  contextMenu.value = null;
}

function openBlankContextMenu(event: MouseEvent): void {
  event.preventDefault();
  selection.value = null;
  contextMenu.value = { x: event.clientX, y: event.clientY, target: { type: 'blank' }, sortOpen: false };
}

function openFolderContextMenu(event: MouseEvent, folder: FileFolderNode): void {
  event.preventDefault();
  selectFolder(folder);
  contextMenu.value = { x: event.clientX, y: event.clientY, target: { type: 'folder', folder }, sortOpen: false };
}

function openFileContextMenu(event: MouseEvent, file: FileItem): void {
  event.preventDefault();
  selectFile(file);
  contextMenu.value = { x: event.clientX, y: event.clientY, target: { type: 'file', file }, sortOpen: false };
}

function handleCtxOpen(): void {
  const target = contextMenu.value?.target;
  if (target?.type !== 'folder') {
    return;
  }
  closeContextMenu();
  enterFolder(target.folder);
}

function handleCtxCopy(): void {
  const target = contextMenu.value?.target;
  if (target?.type !== 'file') {
    return;
  }
  closeContextMenu();
  void handleCopy(target.file);
}

function handleCtxPreview(): void {
  const target = contextMenu.value?.target;
  if (target?.type !== 'file') {
    return;
  }
  openImagePreview(target.file);
}

function handleCtxDownload(): void {
  const target = contextMenu.value?.target;
  if (target?.type !== 'file') {
    return;
  }
  closeContextMenu();
  void handleDownload(target.file);
}

function handleCtxRename(): void {
  const target = contextMenu.value?.target;
  if (!target || target.type === 'blank') {
    return;
  }
  closeContextMenu();
  if (target.type === 'folder') {
    openRenameFolder(target.folder);
  } else {
    openRenameFile(target.file);
  }
}

function handleCtxMove(): void {
  const target = contextMenu.value?.target;
  if (!target || target.type === 'blank') {
    return;
  }
  closeContextMenu();
  if (target.type === 'folder') {
    openMoveFolder(target.folder);
  } else {
    openMoveFile(target.file);
  }
}

function handleCtxDelete(): void {
  const target = contextMenu.value?.target;
  if (!target || target.type === 'blank') {
    return;
  }
  closeContextMenu();
  if (target.type === 'folder') {
    void deleteFolder(target.folder);
  } else {
    void deleteFile(target.file);
  }
}

function handleCtxUpload(): void {
  closeContextMenu();
  triggerUpload();
}

function handleCtxCreateFolder(): void {
  closeContextMenu();
  handleCreateFolder();
}

function handleCtxRefresh(): void {
  closeContextMenu();
  void refresh();
}

function handleCtxSort(option: ExplorerSort): void {
  closeContextMenu();
  setSort(option);
}

function handleDocumentPointerDown(): void {
  if (contextMenu.value) {
    closeContextMenu();
  }
}

function handleDocumentKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && contextMenu.value) {
    closeContextMenu();
  }
}

// ---------- 工具栏操作 ----------

function triggerUpload(): void {
  if (!canUploadHere.value) {
    ElMessage.warning(uploadHint.value);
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
  const folderId = canUploadHere.value ? currentDirId.value : null;
  await browser.uploadFiles(picked, folderId, uploadHint.value);
}

function handleCreateFolder(): void {
  openCreateFolder(currentDir.value?.kind === 'user' ? currentDirId.value : null);
}

function handleRenameSelected(): void {
  if (selectedFile.value) {
    openRenameFile(selectedFile.value);
    return;
  }
  if (selectedFolderItem.value?.kind === 'user') {
    openRenameFolder(selectedFolderItem.value);
  }
}

function handleMoveSelected(): void {
  if (selectedFile.value) {
    openMoveFile(selectedFile.value);
    return;
  }
  if (selectedFolderItem.value?.kind === 'user') {
    openMoveFolder(selectedFolderItem.value);
  }
}

function handleDeleteSelected(): void {
  if (selectedFile.value) {
    void deleteFile(selectedFile.value);
    return;
  }
  if (selectedFolderItem.value?.kind === 'user') {
    void deleteFolder(selectedFolderItem.value);
  }
}

function handleExplorerPageChange(nextPage: number): void {
  selection.value = null;
  handlePageChange(nextPage);
}

function handleExplorerSizeChange(nextSize: number): void {
  selection.value = null;
  handlePageSizeChange(nextSize);
}

onMounted(async () => {
  document.addEventListener('pointerdown', handleDocumentPointerDown);
  document.addEventListener('keydown', handleDocumentKeydown);
  await reloadTree();
  await load();
});

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', handleDocumentPointerDown);
  document.removeEventListener('keydown', handleDocumentKeydown);
});

/** 另一页签操作后切回本页签时刷新：重载文件夹树与当前目录（保留当前目录、导航历史、搜索与排序状态） */
async function refresh(): Promise<void> {
  actionError.value = '';
  await reloadTree();
  await load();
  pruneSelection();
}

defineExpose({ refresh });
</script>

<template>
  <div class="explorer-panel" data-testid="file-explorer-panel">
    <div v-if="actionError" class="manage-error" data-testid="file-action-error">
      <span>{{ actionError }}</span>
    </div>

    <div class="explorer-body">
      <aside class="explorer-sidebar">
        <div class="explorer-sidebar-head">
          <span class="explorer-sidebar-title">文件夹</span>
        </div>
        <button
          type="button"
          class="explorer-root-node"
          :class="{ 'is-current': currentDirId === null }"
          :aria-current="currentDirId === null ? 'true' : undefined"
          data-testid="explorer-root-node"
          @click="handleRootClick"
        >
          <el-icon><Files /></el-icon>
          <span>根目录</span>
        </button>
        <FileFolderTree
          :data="folderTree"
          :loading="treeLoading"
          :current-id="currentDirId"
          @select="handleTreeSelect"
        />
      </aside>

      <section class="explorer-main">
        <nav class="explorer-nav" data-testid="explorer-nav" aria-label="导航栏">
          <div class="explorer-nav-buttons">
            <el-button
              size="small"
              :icon="ArrowLeft"
              :disabled="!canGoBack"
              title="后退"
              aria-label="后退"
              data-testid="explorer-back-btn"
              @click="goBack"
            />
            <el-button
              size="small"
              :icon="ArrowRight"
              :disabled="!canGoForward"
              title="前进"
              aria-label="前进"
              data-testid="explorer-forward-btn"
              @click="goForward"
            />
            <el-button
              size="small"
              :icon="Top"
              :disabled="!canGoUp"
              title="上一级"
              aria-label="上一级"
              data-testid="explorer-up-btn"
              @click="goUp"
            />
          </div>
          <div class="explorer-address" data-testid="explorer-breadcrumb" aria-label="文件夹路径">
            <button
              type="button"
              class="explorer-crumb"
              :class="{ 'is-current': currentDirId === null }"
              :aria-current="currentDirId === null ? 'true' : undefined"
              data-testid="explorer-crumb"
              data-folder-id="root"
              @click="handleRootClick"
            >
              根目录
            </button>
            <template v-for="node in breadcrumbNodes" :key="node.id">
              <span class="explorer-crumb-sep" aria-hidden="true">/</span>
              <button
                type="button"
                class="explorer-crumb"
                :class="{ 'is-current': node.id === currentDirId }"
                :aria-current="node.id === currentDirId ? 'true' : undefined"
                data-testid="explorer-crumb"
                :data-folder-id="node.id"
                @click="handleCrumbClick(node)"
              >
                {{ node.name }}
              </button>
            </template>
          </div>
          <div class="explorer-search">
            <el-input
              v-model="keywordInput"
              class="explorer-search-input"
              placeholder="搜索文件名（全局）"
              clearable
              size="small"
              autocomplete="off"
              data-testid="explorer-search-input"
              @keyup.enter="runGlobalSearch"
              @clear="handleSearchClear"
            />
            <el-button size="small" data-testid="explorer-search-btn" @click="runGlobalSearch">搜索</el-button>
          </div>
        </nav>

        <div class="explorer-toolbar" data-testid="explorer-toolbar">
          <input
            ref="uploadInputRef"
            type="file"
            multiple
            class="file-hidden-input"
            data-testid="explorer-upload-input"
            @change="handleUploadChange"
          />
          <el-button
            v-if="canUploadPerm"
            type="primary"
            size="small"
            :loading="uploading"
            :disabled="!canUploadHere"
            :title="canUploadHere ? undefined : uploadHint"
            data-testid="explorer-upload-btn"
            @click="triggerUpload"
          >
            上传文件
          </el-button>
          <el-button
            v-if="canCreateFolder"
            size="small"
            data-testid="explorer-new-folder-btn"
            @click="handleCreateFolder"
          >
            新建文件夹
          </el-button>
          <el-dropdown trigger="click" popper-class="explorer-sort-popper" @command="setSort">
            <el-button size="small" :icon="ArrowDown" data-testid="explorer-sort-btn">排序：{{ sortLabel }}</el-button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item
                  v-for="option in SORT_OPTIONS"
                  :key="option.value"
                  :command="option.value"
                  :data-testid="`explorer-sort-${option.value}`"
                  :class="{ 'is-current': sortMode === option.value }"
                >
                  {{ option.label }}
                </el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
          <span class="explorer-toolbar-spacer" />
          <template v-if="selectedFile">
            <el-button size="small" data-testid="explorer-copy-btn" @click="handleCopy(selectedFile)">
              复制访问地址
            </el-button>
            <el-button size="small" data-testid="explorer-download-btn" @click="handleDownload(selectedFile)">
              下载
            </el-button>
          </template>
          <el-button
            v-if="canRenameSelected"
            size="small"
            data-testid="explorer-rename-btn"
            @click="handleRenameSelected"
          >
            重命名
          </el-button>
          <el-button v-if="canMoveSelected" size="small" data-testid="explorer-move-btn" @click="handleMoveSelected">
            移动
          </el-button>
          <el-button
            v-if="canDeleteSelected"
            size="small"
            type="danger"
            plain
            data-testid="explorer-delete-btn"
            @click="handleDeleteSelected"
          >
            删除
          </el-button>
        </div>

        <div v-if="isGlobalSearch" class="explorer-search-banner" data-testid="explorer-search-banner">
          <span class="explorer-search-banner-text">全局搜索「{{ keyword }}」：共 {{ total }} 个文件</span>
          <el-button size="small" link type="primary" data-testid="explorer-search-exit-btn" @click="exitSearch">
            返回当前文件夹
          </el-button>
        </div>

        <p v-if="isArchiveDir" class="explorer-hint" data-testid="explorer-readonly-hint">
          当前为归档文件夹（只读）；上传文件或新建文件夹请在用户文件夹中进行。
        </p>

        <div v-if="loadError" class="manage-error" data-testid="explorer-load-error">
          <span>{{ loadError }}</span>
          <el-button size="small" type="primary" @click="load">重新加载</el-button>
        </div>

        <template v-else>
          <div
            v-loading="loading"
            class="explorer-content"
            data-testid="explorer-content"
            @click="clearSelection"
            @contextmenu.prevent.stop="openBlankContextMenu"
          >
            <div
              v-if="visibleFolders.length > 0 || fileEntries.length > 0"
              class="explorer-grid"
              data-testid="explorer-grid"
            >
              <div
                v-for="folder in visibleFolders"
                :key="`folder-${folder.id}`"
                class="explorer-item"
                :class="{ 'is-selected': isFolderSelected(folder), 'is-readonly': folder.readonly }"
                role="button"
                tabindex="0"
                data-testid="explorer-folder-item"
                :data-folder-id="folder.id"
                :data-folder-name="folder.name"
                :data-folder-kind="folder.kind"
                :data-selected="isFolderSelected(folder) ? 'true' : 'false'"
                @click.stop="selectFolder(folder)"
                @dblclick.stop="enterFolder(folder)"
                @contextmenu.prevent.stop="openFolderContextMenu($event, folder)"
                @keydown.enter.stop="enterFolder(folder)"
              >
                <span class="explorer-item-icon is-folder">
                  <el-icon :size="42"><Folder /></el-icon>
                </span>
                <span class="explorer-item-name" data-testid="explorer-item-name">{{ folder.name }}</span>
              </div>
              <div
                v-for="entry in fileEntries"
                :key="`file-${entry.file.id}`"
                class="explorer-item"
                :class="{ 'is-selected': isFileSelected(entry.file) }"
                role="button"
                tabindex="0"
                data-testid="explorer-file-item"
                :data-file-id="entry.file.id"
                :data-file-name="entry.file.name"
                :data-file-icon="entry.icon.kind"
                :data-selected="isFileSelected(entry.file) ? 'true' : 'false'"
                @click.stop="selectFile(entry.file)"
                @dblclick.stop="handleFileDblClick(entry.file)"
                @contextmenu.prevent.stop="openFileContextMenu($event, entry.file)"
              >
                <span class="explorer-item-icon" :class="`is-${entry.icon.kind}`">
                  <img
                    v-if="isImageFile(entry.file) && !failedThumbIds.has(entry.file.id)"
                    :src="entry.file.url"
                    :alt="entry.file.name"
                    loading="lazy"
                    class="explorer-thumb"
                    data-testid="explorer-image-thumb"
                    @error="handleThumbError(entry.file.id)"
                  />
                  <el-icon v-else :size="42"><component :is="entry.icon.icon" /></el-icon>
                </span>
                <span class="explorer-item-name" data-testid="explorer-item-name">{{ entry.file.name }}</span>
                <span v-if="isGlobalSearch" class="explorer-item-location" data-testid="explorer-file-path">
                  {{ entry.file.folderPath.length > 0 ? entry.file.folderPath.join(' / ') : entry.file.folderName }}
                </span>
              </div>
            </div>
            <div v-else class="explorer-empty" data-testid="explorer-empty">{{ emptyText }}</div>
          </div>
          <footer class="list-footer">
            <span class="explorer-total" data-testid="explorer-total">{{ totalText }}</span>
            <ListPagination
              :page="page"
              :page-size="pageSize"
              :total="total"
              testid="explorer"
              @page-change="handleExplorerPageChange"
              @size-change="handleExplorerSizeChange"
            />
          </footer>
        </template>
      </section>
    </div>

    <Teleport to="body">
      <div
        v-if="contextMenu"
        class="desktop-context-menu explorer-context-menu"
        data-testid="explorer-context-menu"
        role="menu"
        :style="contextMenuStyle"
        @pointerdown.stop
        @contextmenu.prevent.stop
      >
        <template v-if="contextMenu.target.type === 'folder'">
          <div class="ctx-item" role="menuitem" data-testid="explorer-ctx-open" @click="handleCtxOpen">打开</div>
          <template v-if="contextMenu.target.folder.kind === 'user'">
            <div class="ctx-divider" role="separator" />
            <div
              v-if="canRename"
              class="ctx-item"
              role="menuitem"
              data-testid="explorer-ctx-rename"
              @click="handleCtxRename"
            >
              重命名
            </div>
            <div v-if="canMove" class="ctx-item" role="menuitem" data-testid="explorer-ctx-move" @click="handleCtxMove">
              移动
            </div>
            <div
              v-if="canDelete"
              class="ctx-item"
              role="menuitem"
              data-testid="explorer-ctx-delete"
              @click="handleCtxDelete"
            >
              删除
            </div>
          </template>
        </template>
        <template v-else-if="contextMenu.target.type === 'file'">
          <div
            v-if="isImageFile(contextMenu.target.file)"
            class="ctx-item"
            role="menuitem"
            data-testid="explorer-ctx-preview"
            @click="handleCtxPreview"
          >
            预览
          </div>
          <div class="ctx-item" role="menuitem" data-testid="explorer-ctx-copy" @click="handleCtxCopy">
            复制访问地址
          </div>
          <div class="ctx-item" role="menuitem" data-testid="explorer-ctx-download" @click="handleCtxDownload">
            下载
          </div>
          <template v-if="canRename || canMove || canDelete">
            <div class="ctx-divider" role="separator" />
            <div
              v-if="canRename"
              class="ctx-item"
              role="menuitem"
              data-testid="explorer-ctx-rename"
              @click="handleCtxRename"
            >
              重命名
            </div>
            <div v-if="canMove" class="ctx-item" role="menuitem" data-testid="explorer-ctx-move" @click="handleCtxMove">
              移动
            </div>
            <div
              v-if="canDelete"
              class="ctx-item"
              role="menuitem"
              data-testid="explorer-ctx-delete"
              @click="handleCtxDelete"
            >
              删除
            </div>
          </template>
        </template>
        <template v-else>
          <div
            v-if="canUploadPerm"
            class="ctx-item"
            :class="{ 'is-disabled': !canUploadHere }"
            role="menuitem"
            data-testid="explorer-ctx-upload"
            @click="handleCtxUpload"
          >
            上传文件
          </div>
          <div
            v-if="canCreateFolder"
            class="ctx-item"
            role="menuitem"
            data-testid="explorer-ctx-new-folder"
            @click="handleCtxCreateFolder"
          >
            新建文件夹
          </div>
          <div v-if="canUploadPerm || canCreateFolder" class="ctx-divider" role="separator" />
          <div
            class="ctx-item ctx-has-sub"
            :class="{ 'is-open': contextMenu.sortOpen }"
            role="menuitem"
            aria-haspopup="menu"
            data-testid="explorer-ctx-sort"
            @mouseenter="contextMenu.sortOpen = true"
            @click.stop="contextMenu.sortOpen = true"
          >
            <span>排序方式</span>
            <span class="ctx-arrow" aria-hidden="true">▸</span>
            <div
              v-show="contextMenu.sortOpen"
              class="ctx-submenu explorer-ctx-submenu"
              role="menu"
              data-testid="explorer-ctx-sort-menu"
            >
              <div
                v-for="option in SORT_OPTIONS"
                :key="option.value"
                class="ctx-item ctx-option"
                :class="{ 'is-checked': sortMode === option.value }"
                role="menuitemradio"
                :aria-checked="sortMode === option.value"
                :data-testid="`explorer-ctx-sort-${option.value}`"
                @mouseenter="contextMenu.sortOpen = true"
                @click.stop="handleCtxSort(option.value)"
              >
                <span class="ctx-check" aria-hidden="true">{{ sortMode === option.value ? '✓' : '' }}</span>
                <span>{{ option.label }}</span>
              </div>
            </div>
          </div>
          <div class="ctx-item" role="menuitem" data-testid="explorer-ctx-refresh" @click="handleCtxRefresh">刷新</div>
        </template>
      </div>
    </Teleport>

    <FileImagePreviewDialog
      v-model="previewVisible"
      v-model:current-id="previewFileId"
      :images="previewImages"
      @download="handleDownload"
    />
    <FileOperationDialogs />
  </div>
</template>

<style scoped>
.explorer-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  user-select: text;
}

.explorer-body {
  display: grid;
  grid-template-columns: 220px minmax(0, 1fr);
  gap: 12px;
  align-items: start;
}

.explorer-sidebar {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  padding: 8px 10px 10px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-lg);
  background: var(--lc-surface);
}

.explorer-sidebar-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.explorer-sidebar-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--lc-text);
}

.explorer-root-node {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  height: 30px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: var(--lc-radius-sm);
  background: transparent;
  color: var(--lc-text-2);
  font-family: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}

.explorer-root-node:hover {
  background: var(--lc-hover-overlay);
  color: var(--lc-text);
}

.explorer-root-node.is-current {
  background: var(--lc-surface-raised);
  border-color: var(--lc-border);
  color: var(--lc-text);
  font-weight: 600;
}

.explorer-main {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.explorer-nav {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.explorer-nav-buttons {
  display: flex;
  align-items: center;
  gap: 4px;
}

.explorer-address {
  display: flex;
  flex: 1 1 220px;
  align-items: center;
  gap: 4px;
  min-width: 160px;
  min-height: 28px;
  padding: 2px 10px;
  overflow: hidden;
  white-space: nowrap;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius);
  background: var(--lc-surface);
  font-size: 13px;
}

.explorer-crumb {
  padding: 0 2px;
  border: none;
  background: transparent;
  color: var(--lc-text-3);
  font-family: inherit;
  font-size: 13px;
  cursor: pointer;
}

.explorer-crumb:hover {
  color: var(--lc-text);
}

.explorer-crumb.is-current {
  color: var(--lc-text);
  font-weight: 600;
}

.explorer-crumb-sep {
  color: var(--lc-text-faint);
}

.explorer-search {
  display: flex;
  flex: 0 1 280px;
  align-items: center;
  gap: 6px;
  min-width: 200px;
}

.explorer-search-input {
  flex: 1 1 auto;
  min-width: 0;
}

.explorer-toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.explorer-toolbar-spacer {
  flex: 1 1 auto;
}

.explorer-search-banner {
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

.explorer-search-banner-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.explorer-hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--lc-text-muted);
}

.file-hidden-input {
  display: none;
}

.explorer-content {
  min-height: 240px;
  padding: 12px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-lg);
  background: var(--lc-surface);
}

.explorer-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(110px, 1fr));
  gap: 8px;
  align-content: start;
}

.explorer-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding: 12px 8px 10px;
  border: 1px solid transparent;
  border-radius: var(--lc-radius);
  text-align: center;
  cursor: default;
  user-select: none;
}

.explorer-item:hover {
  background: var(--lc-hover-overlay);
}

.explorer-item.is-selected {
  background: var(--lc-signal-soft);
  border-color: var(--lc-signal);
}

.explorer-item-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 64px;
  height: 56px;
  color: var(--lc-text-3);
}

.explorer-thumb {
  width: 56px;
  height: 56px;
  object-fit: cover;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius);
  background: var(--lc-surface-raised);
}

.explorer-item-icon.is-folder {
  color: var(--lc-text-2);
}

.explorer-item-icon.is-image {
  color: var(--lc-success);
}

.explorer-item-icon.is-video {
  color: var(--lc-violet);
}

.explorer-item-icon.is-audio {
  color: var(--lc-indigo);
}

.explorer-item-icon.is-pdf {
  color: var(--lc-orange);
}

.explorer-item-name {
  display: -webkit-box;
  max-width: 100%;
  overflow: hidden;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  font-size: 12px;
  line-height: 1.4;
  color: var(--lc-text);
  word-break: break-word;
}

.explorer-item-location {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  color: var(--lc-text-muted);
}

.explorer-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 200px;
  font-size: 13px;
  color: var(--lc-text-muted);
}

.explorer-total {
  font-size: 13px;
  color: var(--lc-text-3);
}
</style>
