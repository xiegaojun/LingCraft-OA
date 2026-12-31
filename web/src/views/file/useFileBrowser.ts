import { computed, reactive, ref, type ComputedRef, type InjectionKey, type Ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  createFileFolder,
  deleteFile as deleteFileApi,
  deleteFileFolder,
  downloadFile,
  fetchFileFolderTree,
  moveFile,
  moveFileFolder,
  renameFile,
  renameFileFolder,
  uploadManagedFiles,
} from '@/api/files';
import { ApiError } from '@/api/http';
import { useAuthStore } from '@/stores/auth';
import type { FileFolderItem, FileFolderNode, FileItem, MenuItem } from '@/types/api';
import {
  collectSubtreeIds,
  flattenFolders,
  writeClipboard,
  type FlatFolder,
  type FolderSelectOption,
} from './file-utils';

/**
 * 文件管理页签共享逻辑（文件管理 / 资源管理器两个页签共用）：
 * 按钮权限、左侧文件夹树、新建/重命名/移动/删除文件夹与文件、上传、复制访问地址、下载，
 * 以及四个操作弹窗的共享状态（弹窗 UI 见 FileOperationDialogs，经 provide/inject 绑定）。
 * 操作成功后的页面刷新与导航由各面板通过 hooks 钩子自行处理，并统一 emit `mutated` 通知另一页签。
 */
export interface FileBrowserDialogs {
  folderVisible: boolean;
  folderMode: 'create' | 'rename';
  folderName: string;
  folderError: string;
  folderSaving: boolean;
  folderCreateParentId: number | null;
  folderTarget: FileFolderNode | null;
  folderMoveVisible: boolean;
  folderMoveTargetId: number;
  folderMoveError: string;
  folderMoveSaving: boolean;
  folderMoveTarget: FileFolderNode | null;
  fileRenameVisible: boolean;
  fileRenameTarget: FileItem | null;
  fileRenameName: string;
  fileRenameError: string;
  fileRenameSaving: boolean;
  fileMoveVisible: boolean;
  fileMoveTarget: FileItem | null;
  fileMoveTargetId: number | null;
  fileMoveError: string;
  fileMoveSaving: boolean;
}

export interface FileBrowserHooks {
  /** 数据发生变更后通知父级（另一页签切回时刷新） */
  onMutated: () => void;
  afterFolderCreated: (folder: FileFolderItem) => Promise<void> | void;
  afterFolderRenamed: (folder: FileFolderItem) => Promise<void> | void;
  afterFolderMoved: (folder: FileFolderItem) => Promise<void> | void;
  afterFolderDeleted: () => Promise<void> | void;
  afterUploaded: () => Promise<void> | void;
  afterFileRenamed: () => Promise<void> | void;
  afterFileMoved: () => Promise<void> | void;
  afterFileDeleted: () => Promise<void> | void;
}

export interface FileBrowser {
  canUploadPerm: ComputedRef<boolean>;
  canCreateFolder: ComputedRef<boolean>;
  canRename: ComputedRef<boolean>;
  canMove: ComputedRef<boolean>;
  canDelete: ComputedRef<boolean>;
  folderTree: Ref<FileFolderNode[]>;
  treeLoading: Ref<boolean>;
  actionError: Ref<string>;
  uploading: Ref<boolean>;
  flatFolders: ComputedRef<FlatFolder[]>;
  userFolderOptions: ComputedRef<FolderSelectOption[]>;
  folderMoveOptions: ComputedRef<FolderSelectOption[]>;
  dialogs: FileBrowserDialogs;
  loadTree: () => Promise<FileFolderNode[] | null>;
  openCreateFolder: (parentId: number | null) => void;
  openRenameFolder: (folder: FileFolderNode) => void;
  submitFolderDialog: () => Promise<void>;
  openMoveFolder: (folder: FileFolderNode) => void;
  submitMoveFolder: () => Promise<void>;
  deleteFolder: (folder: FileFolderNode) => Promise<void>;
  handleCopy: (file: FileItem) => Promise<void>;
  handleDownload: (file: FileItem) => Promise<void>;
  openRenameFile: (file: FileItem) => void;
  submitRenameFile: () => Promise<void>;
  openMoveFile: (file: FileItem) => void;
  submitMoveFile: () => Promise<void>;
  deleteFile: (file: FileItem) => Promise<void>;
  uploadFiles: (picked: File[], folderId: number | null, invalidMessage: string) => Promise<void>;
}

export const FILE_BROWSER_KEY: InjectionKey<FileBrowser> = Symbol('file-browser');

export function useFileBrowser(menu: MenuItem, hooks: FileBrowserHooks): FileBrowser {
  const auth = useAuthStore();
  const canUploadPerm = computed(() => auth.hasMenuButton(menu.id, 'upload'));
  const canCreateFolder = computed(() => auth.hasMenuButton(menu.id, 'createFolder'));
  const canRename = computed(() => auth.hasMenuButton(menu.id, 'rename'));
  const canMove = computed(() => auth.hasMenuButton(menu.id, 'move'));
  const canDelete = computed(() => auth.hasMenuButton(menu.id, 'delete'));

  const folderTree = ref<FileFolderNode[]>([]);
  const treeLoading = ref(false);
  const actionError = ref('');
  const uploading = ref(false);

  const flatFolders = computed(() => flattenFolders(folderTree.value));
  const userFolderOptions = computed<FolderSelectOption[]>(() =>
    flatFolders.value
      .filter(({ node }) => node.kind === 'user')
      .map(({ node, depth }) => ({
        id: node.id,
        label: `${'　'.repeat(depth)}${depth > 0 ? '└ ' : ''}${node.name}`,
      })),
  );

  const dialogs = reactive<FileBrowserDialogs>({
    folderVisible: false,
    folderMode: 'create',
    folderName: '',
    folderError: '',
    folderSaving: false,
    folderCreateParentId: null,
    folderTarget: null,
    folderMoveVisible: false,
    folderMoveTargetId: 0,
    folderMoveError: '',
    folderMoveSaving: false,
    folderMoveTarget: null,
    fileRenameVisible: false,
    fileRenameTarget: null,
    fileRenameName: '',
    fileRenameError: '',
    fileRenameSaving: false,
    fileMoveVisible: false,
    fileMoveTarget: null,
    fileMoveTargetId: null,
    fileMoveError: '',
    fileMoveSaving: false,
  });

  const folderMoveOptions = computed<FolderSelectOption[]>(() => {
    const moving = dialogs.folderMoveTarget;
    const blocked = moving ? collectSubtreeIds(moving) : new Set<number>();
    return [{ id: 0, label: '根目录（顶级）' }, ...userFolderOptions.value.filter((option) => !blocked.has(option.id))];
  });

  async function loadTree(): Promise<FileFolderNode[] | null> {
    treeLoading.value = true;
    try {
      const tree = await fetchFileFolderTree();
      folderTree.value = tree;
      return tree;
    } catch (error) {
      actionError.value = error instanceof ApiError ? error.message : '文件夹加载失败，请稍后重试';
      return null;
    } finally {
      treeLoading.value = false;
    }
  }

  // ---------- 上传 ----------

  async function uploadFiles(picked: File[], folderId: number | null, invalidMessage: string): Promise<void> {
    if (picked.length === 0) {
      return;
    }
    if (folderId === null) {
      actionError.value = invalidMessage;
      return;
    }
    uploading.value = true;
    actionError.value = '';
    try {
      const uploaded = await uploadManagedFiles(picked, folderId);
      ElMessage.success(`已上传 ${uploaded.length} 个文件`);
      await hooks.afterUploaded();
      hooks.onMutated();
    } catch (error) {
      actionError.value = error instanceof ApiError ? error.message : '上传失败，请稍后重试';
      ElMessage.error(actionError.value);
    } finally {
      uploading.value = false;
    }
  }

  // ---------- 文件夹操作 ----------

  function openCreateFolder(parentId: number | null): void {
    dialogs.folderMode = 'create';
    dialogs.folderCreateParentId = parentId;
    dialogs.folderName = '';
    dialogs.folderError = '';
    dialogs.folderVisible = true;
  }

  function openRenameFolder(folder: FileFolderNode): void {
    if (folder.kind !== 'user') {
      return;
    }
    dialogs.folderMode = 'rename';
    dialogs.folderTarget = folder;
    dialogs.folderName = folder.name;
    dialogs.folderError = '';
    dialogs.folderVisible = true;
  }

  async function submitFolderDialog(): Promise<void> {
    if (dialogs.folderSaving) {
      return;
    }
    dialogs.folderSaving = true;
    dialogs.folderError = '';
    try {
      if (dialogs.folderMode === 'create') {
        const created = await createFileFolder({
          name: dialogs.folderName.trim(),
          parentId: dialogs.folderCreateParentId,
        });
        dialogs.folderVisible = false;
        ElMessage.success('文件夹已创建');
        await hooks.afterFolderCreated(created);
        hooks.onMutated();
      } else {
        const target = dialogs.folderTarget;
        if (!target) {
          return;
        }
        const updated = await renameFileFolder(target.id, dialogs.folderName.trim());
        dialogs.folderVisible = false;
        ElMessage.success('文件夹已重命名');
        await hooks.afterFolderRenamed(updated);
        hooks.onMutated();
      }
    } catch (error) {
      dialogs.folderError = error instanceof ApiError ? error.message : '操作失败，请稍后重试';
    } finally {
      dialogs.folderSaving = false;
    }
  }

  function openMoveFolder(folder: FileFolderNode): void {
    if (folder.kind !== 'user') {
      return;
    }
    dialogs.folderMoveTarget = folder;
    dialogs.folderMoveTargetId = folder.parentId ?? 0;
    dialogs.folderMoveError = '';
    dialogs.folderMoveVisible = true;
  }

  async function submitMoveFolder(): Promise<void> {
    const target = dialogs.folderMoveTarget;
    if (!target || dialogs.folderMoveSaving) {
      return;
    }
    dialogs.folderMoveSaving = true;
    dialogs.folderMoveError = '';
    try {
      const updated = await moveFileFolder(
        target.id,
        dialogs.folderMoveTargetId === 0 ? null : dialogs.folderMoveTargetId,
      );
      dialogs.folderMoveVisible = false;
      ElMessage.success('文件夹已移动');
      await hooks.afterFolderMoved(updated);
      hooks.onMutated();
    } catch (error) {
      dialogs.folderMoveError = error instanceof ApiError ? error.message : '移动失败，请稍后重试';
    } finally {
      dialogs.folderMoveSaving = false;
    }
  }

  async function deleteFolder(folder: FileFolderNode): Promise<void> {
    if (folder.kind !== 'user') {
      return;
    }
    try {
      await ElMessageBox.confirm(
        `确定删除文件夹「${folder.name}」？其中的子文件夹与文件将一并删除，删除后可在回收站中恢复。`,
        '删除文件夹',
        {
          type: 'warning',
          confirmButtonText: '删除',
          cancelButtonText: '取消',
        },
      );
    } catch {
      return;
    }
    try {
      await deleteFileFolder(folder.id);
      ElMessage.success('文件夹已删除');
      await hooks.afterFolderDeleted();
      hooks.onMutated();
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

  function openRenameFile(file: FileItem): void {
    dialogs.fileRenameTarget = file;
    dialogs.fileRenameName = file.name;
    dialogs.fileRenameError = '';
    dialogs.fileRenameVisible = true;
  }

  async function submitRenameFile(): Promise<void> {
    const target = dialogs.fileRenameTarget;
    if (!target || dialogs.fileRenameSaving) {
      return;
    }
    dialogs.fileRenameSaving = true;
    dialogs.fileRenameError = '';
    try {
      await renameFile(target.id, dialogs.fileRenameName.trim());
      dialogs.fileRenameVisible = false;
      ElMessage.success('文件已重命名');
      await hooks.afterFileRenamed();
      hooks.onMutated();
    } catch (error) {
      dialogs.fileRenameError = error instanceof ApiError ? error.message : '重命名失败，请稍后重试';
    } finally {
      dialogs.fileRenameSaving = false;
    }
  }

  function openMoveFile(file: FileItem): void {
    dialogs.fileMoveTarget = file;
    const currentOption = userFolderOptions.value.find((option) => option.id === file.folderId);
    dialogs.fileMoveTargetId = currentOption?.id ?? null;
    dialogs.fileMoveError = '';
    dialogs.fileMoveVisible = true;
  }

  async function submitMoveFile(): Promise<void> {
    const target = dialogs.fileMoveTarget;
    if (!target || dialogs.fileMoveSaving) {
      return;
    }
    if (dialogs.fileMoveTargetId === null) {
      dialogs.fileMoveError = '请选择目标文件夹';
      return;
    }
    dialogs.fileMoveSaving = true;
    dialogs.fileMoveError = '';
    try {
      await moveFile(target.id, dialogs.fileMoveTargetId);
      dialogs.fileMoveVisible = false;
      ElMessage.success('文件已移动');
      await hooks.afterFileMoved();
      hooks.onMutated();
    } catch (error) {
      dialogs.fileMoveError = error instanceof ApiError ? error.message : '移动失败，请稍后重试';
    } finally {
      dialogs.fileMoveSaving = false;
    }
  }

  async function deleteFile(file: FileItem): Promise<void> {
    try {
      await ElMessageBox.confirm(`确定删除文件「${file.name}」？删除后访问地址将失效，可在回收站中恢复。`, '删除文件', {
        type: 'warning',
        confirmButtonText: '删除',
        cancelButtonText: '取消',
      });
    } catch {
      return;
    }
    try {
      await deleteFileApi(file.id);
      ElMessage.success('文件已删除');
      await hooks.afterFileDeleted();
      hooks.onMutated();
    } catch (error) {
      ElMessage.error(error instanceof ApiError ? error.message : '删除失败，请稍后重试');
    }
  }

  return {
    canUploadPerm,
    canCreateFolder,
    canRename,
    canMove,
    canDelete,
    folderTree,
    treeLoading,
    actionError,
    uploading,
    flatFolders,
    userFolderOptions,
    folderMoveOptions,
    dialogs,
    loadTree,
    openCreateFolder,
    openRenameFolder,
    submitFolderDialog,
    openMoveFolder,
    submitMoveFolder,
    deleteFolder,
    handleCopy,
    handleDownload,
    openRenameFile,
    submitRenameFile,
    openMoveFile,
    submitMoveFile,
    deleteFile,
    uploadFiles,
  };
}
