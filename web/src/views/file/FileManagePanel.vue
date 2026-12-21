<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox, ElTree } from 'element-plus';
import {
  createFileFolder,
  deleteFile,
  deleteFileFolder,
  downloadFile,
  fetchFileFolderTree,
  fetchFiles,
  moveFile,
  moveFileFolder,
  renameFile,
  renameFileFolder,
  searchFiles,
  uploadManagedFiles,
} from '@/api/files';
import { ApiError } from '@/api/http';
import ListPagination from '@/components/ListPagination.vue';
import { usePagedList } from '@/composables/usePagedList';
import { useAuthStore } from '@/stores/auth';
import type { FileFolderNode, FileItem, MenuItem } from '@/types/api';

/**
 * 文件管理单个页签实例的内容面板（页签壳见 FileManageView）：每个实例独立维护文件夹树、当前文件夹、列表与工具栏状态。
 * 左侧文件夹树（系统/业务按日期归档的只读根 + 用户自建文件夹）、右侧面包屑 + 工具栏（上传多选/新建文件夹）+ 文件列表。
 * 文件免登录直链为 /files/<uuid>；「复制访问地址」拼接当前页面 origin；归档文件夹只读（不可改名/移动/删除/上传）。
 * 本实例发生数据变更（上传/文件夹或文件增删改移）后向父级 emit `mutated`，供另一页签切回时刷新。
 */
const props = defineProps<{
  menu: MenuItem;
}>();

const emit = defineEmits<{
  (event: 'mutated'): void;
}>();

const auth = useAuthStore();
const canUploadPerm = computed(() => auth.hasMenuButton(props.menu.id, 'upload'));
const canCreateFolder = computed(() => auth.hasMenuButton(props.menu.id, 'createFolder'));
const canRename = computed(() => auth.hasMenuButton(props.menu.id, 'rename'));
const canMove = computed(() => auth.hasMenuButton(props.menu.id, 'move'));
const canDelete = computed(() => auth.hasMenuButton(props.menu.id, 'delete'));

const SOURCE_LABELS: Record<string, string> = {
  system: '系统',
  business: '业务',
  file: '文件管理',
};

interface FlatFolder {
  node: FileFolderNode;
  depth: number;
}

const treeRef = ref<InstanceType<typeof ElTree> | null>(null);
const folderTree = ref<FileFolderNode[]>([]);
const treeLoading = ref(false);
const selectedFolderId = ref<number | null>(null);
const actionError = ref('');
const uploading = ref(false);
const uploadInputRef = ref<HTMLInputElement | null>(null);

function flattenFolders(nodes: FileFolderNode[], depth = 0, out: FlatFolder[] = []): FlatFolder[] {
  for (const node of nodes) {
    out.push({ node, depth });
    flattenFolders(node.children ?? [], depth + 1, out);
  }
  return out;
}

function findFolder(nodes: FileFolderNode[], id: number | null): FileFolderNode | null {
  if (id === null) {
    return null;
  }
  for (const node of nodes) {
    if (node.id === id) {
      return node;
    }
    const found = findFolder(node.children ?? [], id);
    if (found) {
      return found;
    }
  }
  return null;
}

function folderPathNodes(nodes: FileFolderNode[], id: number | null): FileFolderNode[] {
  if (id === null) {
    return [];
  }
  for (const node of nodes) {
    if (node.id === id) {
      return [node];
    }
    const childPath = folderPathNodes(node.children ?? [], id);
    if (childPath.length > 0) {
      return [node, ...childPath];
    }
  }
  return [];
}

function collectSubtreeIds(node: FileFolderNode): Set<number> {
  const ids = new Set<number>();
  const stack: FileFolderNode[] = [node];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (ids.has(current.id)) {
      continue;
    }
    ids.add(current.id);
    stack.push(...(current.children ?? []));
  }
  return ids;
}

const flatFolders = computed(() => flattenFolders(folderTree.value));
const selectedFolder = computed(() => findFolder(folderTree.value, selectedFolderId.value));
const breadcrumbNodes = computed(() => folderPathNodes(folderTree.value, selectedFolderId.value));
const selectedIsUserFolder = computed(() => selectedFolder.value?.kind === 'user');
const canUpload = computed(() => selectedIsUserFolder.value);

const userFolderOptions = computed(() =>
  flatFolders.value
    .filter(({ node }) => node.kind === 'user')
    .map(({ node, depth }) => ({
      id: node.id,
      label: `${'　'.repeat(depth)}${depth > 0 ? '└ ' : ''}${node.name}`,
    })),
);

/** 列表模式：folder 为当前文件夹（含文件夹内关键词过滤），global 为跨文件夹全局搜索结果 */
const searchMode = ref<'folder' | 'global'>('folder');
const isGlobalSearch = computed(() => searchMode.value === 'global');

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
  (query) =>
    searchMode.value === 'global'
      ? searchFiles({ page: query.page, pageSize: query.pageSize, keyword: query.keyword })
      : fetchFiles({
          page: query.page,
          pageSize: query.pageSize,
          keyword: query.keyword,
          folderId: selectedFolderId.value ?? undefined,
        }),
  '文件加载失败，请稍后重试',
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

function syncTreeCurrentKey(): void {
  treeRef.value?.setCurrentKey(selectedFolderId.value);
}

async function loadTree(): Promise<void> {
  treeLoading.value = true;
  try {
    const tree = await fetchFileFolderTree();
    folderTree.value = tree;
    if (selectedFolderId.value === null || !findFolder(tree, selectedFolderId.value)) {
      selectedFolderId.value = tree[0]?.id ?? null;
    }
    await nextTick();
    syncTreeCurrentKey();
  } catch (error) {
    actionError.value = error instanceof ApiError ? error.message : '文件夹加载失败，请稍后重试';
  } finally {
    treeLoading.value = false;
  }
}

onMounted(async () => {
  await loadTree();
  await load();
});

/** 另一页签操作后切回本页签时刷新：重载文件夹树与当前列表（保留当前选中文件夹、关键词与分页状态） */
async function refresh(): Promise<void> {
  actionError.value = '';
  await loadTree();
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
  void nextTick(syncTreeCurrentKey);
  reset();
}

function formatFileSize(size: number): string {
  if (size < 1024) {
    return `${size} B`;
  }
  if (size < 1024 * 1024) {
    return `${(size / 1024).toFixed(1)} KB`;
  }
  if (size < 1024 * 1024 * 1024) {
    return `${(size / 1024 / 1024).toFixed(1)} MB`;
  }
  return `${(size / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

function sourceLabel(source: string): string {
  return SOURCE_LABELS[source] ?? source;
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
  const folderId = selectedFolderId.value;
  if (picked.length === 0 || folderId === null) {
    return;
  }
  if (!selectedIsUserFolder.value) {
    actionError.value = '归档文件夹只读，请选择或新建用户文件夹后上传';
    return;
  }
  uploading.value = true;
  actionError.value = '';
  try {
    const uploaded = await uploadManagedFiles(picked, folderId);
    ElMessage.success(`已上传 ${uploaded.length} 个文件`);
    await load();
    emit('mutated');
  } catch (error) {
    actionError.value = error instanceof ApiError ? error.message : '上传失败，请稍后重试';
    ElMessage.error(actionError.value);
  } finally {
    uploading.value = false;
  }
}

// ---------- 文件夹操作 ----------

const folderDialogVisible = ref(false);
const folderDialogMode = ref<'create' | 'rename'>('create');
const folderDialogName = ref('');
const folderDialogError = ref('');
const folderSaving = ref(false);
const folderCreateParentId = ref<number | null>(null);

function openCreateFolder(): void {
  folderDialogMode.value = 'create';
  folderCreateParentId.value = selectedIsUserFolder.value ? selectedFolderId.value : null;
  folderDialogName.value = '';
  folderDialogError.value = '';
  folderDialogVisible.value = true;
}

function openRenameFolder(): void {
  if (!selectedFolder.value || !selectedIsUserFolder.value) {
    return;
  }
  folderDialogMode.value = 'rename';
  folderDialogName.value = selectedFolder.value.name;
  folderDialogError.value = '';
  folderDialogVisible.value = true;
}

async function submitFolderDialog(): Promise<void> {
  if (folderSaving.value) {
    return;
  }
  folderSaving.value = true;
  folderDialogError.value = '';
  try {
    if (folderDialogMode.value === 'create') {
      const created = await createFileFolder({
        name: folderDialogName.value.trim(),
        parentId: folderCreateParentId.value,
      });
      folderDialogVisible.value = false;
      ElMessage.success('文件夹已创建');
      selectedFolderId.value = created.id;
      await loadTree();
      handleReset();
      emit('mutated');
    } else {
      const target = selectedFolder.value;
      if (!target) {
        return;
      }
      const updated = await renameFileFolder(target.id, folderDialogName.value.trim());
      folderDialogVisible.value = false;
      ElMessage.success('文件夹已重命名');
      selectedFolderId.value = updated.id;
      await loadTree();
      await load();
      emit('mutated');
    }
  } catch (error) {
    folderDialogError.value = error instanceof ApiError ? error.message : '操作失败，请稍后重试';
  } finally {
    folderSaving.value = false;
  }
}

const folderMoveVisible = ref(false);
const folderMoveTargetId = ref<number>(0);
const folderMoveError = ref('');
const folderMoveSaving = ref(false);

const folderMoveOptions = computed(() => {
  const moving = selectedFolder.value;
  const blocked = moving ? collectSubtreeIds(moving) : new Set<number>();
  return [{ id: 0, label: '根目录（顶级）' }, ...userFolderOptions.value.filter((option) => !blocked.has(option.id))];
});

function openMoveFolder(): void {
  if (!selectedFolder.value || !selectedIsUserFolder.value) {
    return;
  }
  folderMoveTargetId.value = selectedFolder.value.parentId ?? 0;
  folderMoveError.value = '';
  folderMoveVisible.value = true;
}

async function submitMoveFolder(): Promise<void> {
  const target = selectedFolder.value;
  if (!target || folderMoveSaving.value) {
    return;
  }
  folderMoveSaving.value = true;
  folderMoveError.value = '';
  try {
    const updated = await moveFileFolder(target.id, folderMoveTargetId.value === 0 ? null : folderMoveTargetId.value);
    folderMoveVisible.value = false;
    ElMessage.success('文件夹已移动');
    selectedFolderId.value = updated.id;
    await loadTree();
    await load();
    emit('mutated');
  } catch (error) {
    folderMoveError.value = error instanceof ApiError ? error.message : '移动失败，请稍后重试';
  } finally {
    folderMoveSaving.value = false;
  }
}

async function handleDeleteFolder(): Promise<void> {
  const target = selectedFolder.value;
  if (!target || !selectedIsUserFolder.value) {
    return;
  }
  try {
    await ElMessageBox.confirm(`确定删除文件夹「${target.name}」？其中的子文件夹与文件将一并删除。`, '删除文件夹', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    });
  } catch {
    return;
  }
  try {
    await deleteFileFolder(target.id);
    ElMessage.success('文件夹已删除');
    selectedFolderId.value = null;
    await loadTree();
    handleReset();
    emit('mutated');
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '删除失败，请稍后重试');
  }
}

// ---------- 文件操作 ----------

async function handleCopy(file: FileItem): Promise<void> {
  const fullUrl = `${window.location.origin}${file.url}`;
  try {
    await writeClipboard(fullUrl);
    ElMessage.success('访问地址已复制');
  } catch {
    ElMessage.error('复制失败，请手动复制访问地址');
  }
}

async function writeClipboard(text: string): Promise<void> {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // 回退到 execCommand 复制
    }
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.top = '-1000px';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  const copied = (() => {
    try {
      return document.execCommand('copy');
    } finally {
      textarea.remove();
    }
  })();
  if (!copied) {
    throw new Error('copy failed');
  }
}

async function handleDownload(file: FileItem): Promise<void> {
  try {
    const blob = await downloadFile(file.id);
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = file.name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 2000);
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '下载失败，请稍后重试');
  }
}

const fileRenameVisible = ref(false);
const fileRenameTarget = ref<FileItem | null>(null);
const fileRenameName = ref('');
const fileRenameError = ref('');
const fileRenameSaving = ref(false);

function openRenameFile(file: FileItem): void {
  fileRenameTarget.value = file;
  fileRenameName.value = file.name;
  fileRenameError.value = '';
  fileRenameVisible.value = true;
}

async function submitRenameFile(): Promise<void> {
  const target = fileRenameTarget.value;
  if (!target || fileRenameSaving.value) {
    return;
  }
  fileRenameSaving.value = true;
  fileRenameError.value = '';
  try {
    await renameFile(target.id, fileRenameName.value.trim());
    fileRenameVisible.value = false;
    ElMessage.success('文件已重命名');
    await load();
    emit('mutated');
  } catch (error) {
    fileRenameError.value = error instanceof ApiError ? error.message : '重命名失败，请稍后重试';
  } finally {
    fileRenameSaving.value = false;
  }
}

const fileMoveVisible = ref(false);
const fileMoveTarget = ref<FileItem | null>(null);
const fileMoveTargetId = ref<number | null>(null);
const fileMoveError = ref('');
const fileMoveSaving = ref(false);

function openMoveFile(file: FileItem): void {
  fileMoveTarget.value = file;
  const currentOption = userFolderOptions.value.find((option) => option.id === file.folderId);
  fileMoveTargetId.value = currentOption?.id ?? null;
  fileMoveError.value = '';
  fileMoveVisible.value = true;
}

async function submitMoveFile(): Promise<void> {
  const target = fileMoveTarget.value;
  if (!target || fileMoveSaving.value) {
    return;
  }
  if (fileMoveTargetId.value === null) {
    fileMoveError.value = '请选择目标文件夹';
    return;
  }
  fileMoveSaving.value = true;
  fileMoveError.value = '';
  try {
    await moveFile(target.id, fileMoveTargetId.value);
    fileMoveVisible.value = false;
    ElMessage.success('文件已移动');
    await load();
    emit('mutated');
  } catch (error) {
    fileMoveError.value = error instanceof ApiError ? error.message : '移动失败，请稍后重试';
  } finally {
    fileMoveSaving.value = false;
  }
}

async function handleDeleteFile(file: FileItem): Promise<void> {
  try {
    await ElMessageBox.confirm(`确定删除文件「${file.name}」？删除后访问地址将失效。`, '删除文件', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    });
  } catch {
    return;
  }
  try {
    await deleteFile(file.id);
    ElMessage.success('文件已删除');
    await load();
    emit('mutated');
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '删除失败，请稍后重试');
  }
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
            @click="openCreateFolder"
          >
            新建文件夹
          </el-button>
        </div>
        <div v-loading="treeLoading" class="file-tree-wrap">
          <el-tree
            ref="treeRef"
            class="file-tree"
            :data="folderTree"
            node-key="id"
            :props="{ label: 'name', children: 'children' }"
            default-expand-all
            highlight-current
            :expand-on-click-node="false"
            data-testid="file-tree"
            @node-click="handleNodeClick"
          >
            <template #default="{ data }">
              <span
                class="file-tree-node"
                data-testid="file-folder-node"
                :data-folder-id="data.id"
                :data-folder-name="data.name"
                :data-folder-kind="data.kind"
              >
                <span class="file-tree-node-name">{{ data.name }}</span>
                <span v-if="data.readonly" class="file-tree-node-tag">只读</span>
              </span>
            </template>
          </el-tree>
        </div>
        <div v-if="selectedIsUserFolder" class="file-folder-actions">
          <el-button v-if="canRename" size="small" data-testid="file-folder-rename-btn" @click="openRenameFolder">
            重命名
          </el-button>
          <el-button v-if="canMove" size="small" data-testid="file-folder-move-btn" @click="openMoveFolder">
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
            v-loading="loading"
            :data="files"
            row-key="id"
            size="small"
            border
            :empty-text="isGlobalSearch ? '未找到匹配的文件' : '当前文件夹暂无文件'"
            data-testid="file-table"
          >
            <el-table-column label="名称" min-width="180" show-overflow-tooltip>
              <template #default="{ row }">
                <span class="file-name" data-testid="file-name">{{ row.name }}</span>
              </template>
            </el-table-column>
            <el-table-column v-if="isGlobalSearch" label="所在文件夹" min-width="160" show-overflow-tooltip>
              <template #default="{ row }">
                <span class="file-folder-path" data-testid="file-folder-path">
                  {{ row.folderPath.length > 0 ? row.folderPath.join(' / ') : row.folderName }}
                </span>
              </template>
            </el-table-column>
            <el-table-column label="大小" width="96" align="right">
              <template #default="{ row }">{{ formatFileSize(row.size) }}</template>
            </el-table-column>
            <el-table-column label="类型" min-width="120" show-overflow-tooltip>
              <template #default="{ row }">
                <span class="file-mime">{{ row.mime }}</span>
              </template>
            </el-table-column>
            <el-table-column label="来源" width="92" align="center">
              <template #default="{ row }">
                <el-tag size="small" type="info">{{ sourceLabel(row.source) }}</el-tag>
              </template>
            </el-table-column>
            <el-table-column label="上传人" min-width="96" show-overflow-tooltip>
              <template #default="{ row }">{{ row.uploaderName ?? '—' }}</template>
            </el-table-column>
            <el-table-column label="时间" width="152" show-overflow-tooltip>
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
                    @click="handleDeleteFile(row)"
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

    <el-dialog
      v-model="folderDialogVisible"
      :title="folderDialogMode === 'create' ? '新建文件夹' : '重命名文件夹'"
      width="420px"
      destroy-on-close
    >
      <div v-if="folderDialogError" class="dialog-error" data-testid="file-folder-dialog-error">
        {{ folderDialogError }}
      </div>
      <p v-if="folderDialogMode === 'create'" class="file-dialog-hint">
        {{ folderCreateParentId === null ? '将创建在根目录' : '将创建在当前文件夹下' }}
      </p>
      <el-input
        v-model="folderDialogName"
        size="small"
        maxlength="64"
        placeholder="请输入文件夹名称"
        data-testid="file-folder-name-input"
        @keyup.enter="submitFolderDialog"
      />
      <template #footer>
        <el-button size="small" data-testid="file-folder-cancel" @click="folderDialogVisible = false">取消</el-button>
        <el-button
          size="small"
          type="primary"
          :loading="folderSaving"
          data-testid="file-folder-submit"
          @click="submitFolderDialog"
        >
          保存
        </el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="folderMoveVisible" title="移动文件夹" width="420px" destroy-on-close>
      <div v-if="folderMoveError" class="dialog-error" data-testid="file-folder-move-error">
        {{ folderMoveError }}
      </div>
      <el-select
        v-model="folderMoveTargetId"
        size="small"
        class="dialog-select"
        placeholder="选择目标位置"
        data-testid="file-folder-move-select"
      >
        <el-option v-for="option in folderMoveOptions" :key="option.id" :label="option.label" :value="option.id" />
      </el-select>
      <template #footer>
        <el-button size="small" data-testid="file-folder-move-cancel" @click="folderMoveVisible = false"
          >取消</el-button
        >
        <el-button
          size="small"
          type="primary"
          :loading="folderMoveSaving"
          data-testid="file-folder-move-submit"
          @click="submitMoveFolder"
        >
          确定
        </el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="fileRenameVisible" title="重命名文件" width="420px" destroy-on-close>
      <div v-if="fileRenameError" class="dialog-error" data-testid="file-rename-error">{{ fileRenameError }}</div>
      <el-input
        v-model="fileRenameName"
        size="small"
        maxlength="255"
        placeholder="请输入文件名"
        data-testid="file-rename-input"
        @keyup.enter="submitRenameFile"
      />
      <template #footer>
        <el-button size="small" data-testid="file-rename-cancel" @click="fileRenameVisible = false">取消</el-button>
        <el-button
          size="small"
          type="primary"
          :loading="fileRenameSaving"
          data-testid="file-rename-submit"
          @click="submitRenameFile"
        >
          保存
        </el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="fileMoveVisible" title="移动文件" width="420px" destroy-on-close>
      <div v-if="fileMoveError" class="dialog-error" data-testid="file-move-error">{{ fileMoveError }}</div>
      <el-select
        v-model="fileMoveTargetId"
        size="small"
        class="dialog-select"
        placeholder="选择目标文件夹"
        data-testid="file-move-select"
      >
        <el-option v-for="option in userFolderOptions" :key="option.id" :label="option.label" :value="option.id" />
      </el-select>
      <p v-if="userFolderOptions.length === 0" class="file-dialog-hint">暂无可用的用户文件夹，请先新建文件夹。</p>
      <template #footer>
        <el-button size="small" data-testid="file-move-cancel" @click="fileMoveVisible = false">取消</el-button>
        <el-button
          size="small"
          type="primary"
          :loading="fileMoveSaving"
          data-testid="file-move-submit"
          @click="submitMoveFile"
        >
          确定
        </el-button>
      </template>
    </el-dialog>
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

.file-name {
  font-weight: 600;
  color: var(--lc-text);
}

.file-mime {
  color: var(--lc-text-3);
}

.file-total {
  font-size: 13px;
  color: var(--lc-text-3);
}

.file-dialog-hint {
  margin: 0 0 8px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--lc-text-muted);
}
</style>
