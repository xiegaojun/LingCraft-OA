<script setup lang="ts">
import { inject } from 'vue';
import { FILE_BROWSER_KEY } from './useFileBrowser';

/**
 * 文件管理操作弹窗（新建/重命名文件夹、移动文件夹、重命名文件、移动文件）：
 * 两个页签共用；状态与提交逻辑来自 useFileBrowser（经 provide/inject 注入）。
 */
const browser = inject(FILE_BROWSER_KEY);
if (!browser) {
  throw new Error('FileOperationDialogs 必须在文件管理面板内使用');
}
const {
  dialogs,
  userFolderOptions,
  folderMoveOptions,
  submitFolderDialog,
  submitMoveFolder,
  submitRenameFile,
  submitMoveFile,
} = browser;
</script>

<template>
  <el-dialog
    v-model="dialogs.folderVisible"
    :title="dialogs.folderMode === 'create' ? '新建文件夹' : '重命名文件夹'"
    width="420px"
    destroy-on-close
  >
    <div v-if="dialogs.folderError" class="dialog-error" data-testid="file-folder-dialog-error">
      {{ dialogs.folderError }}
    </div>
    <p v-if="dialogs.folderMode === 'create'" class="file-dialog-hint">
      {{ dialogs.folderCreateParentId === null ? '将创建在根目录' : '将创建在当前文件夹下' }}
    </p>
    <el-input
      v-model="dialogs.folderName"
      size="small"
      maxlength="64"
      placeholder="请输入文件夹名称"
      data-testid="file-folder-name-input"
      @keyup.enter="submitFolderDialog"
    />
    <template #footer>
      <el-button size="small" data-testid="file-folder-cancel" @click="dialogs.folderVisible = false">取消</el-button>
      <el-button
        size="small"
        type="primary"
        :loading="dialogs.folderSaving"
        data-testid="file-folder-submit"
        @click="submitFolderDialog"
      >
        保存
      </el-button>
    </template>
  </el-dialog>

  <el-dialog v-model="dialogs.folderMoveVisible" title="移动文件夹" width="420px" destroy-on-close>
    <div v-if="dialogs.folderMoveError" class="dialog-error" data-testid="file-folder-move-error">
      {{ dialogs.folderMoveError }}
    </div>
    <el-select
      v-model="dialogs.folderMoveTargetId"
      size="small"
      class="dialog-select"
      placeholder="选择目标位置"
      data-testid="file-folder-move-select"
    >
      <el-option v-for="option in folderMoveOptions" :key="option.id" :label="option.label" :value="option.id" />
    </el-select>
    <template #footer>
      <el-button size="small" data-testid="file-folder-move-cancel" @click="dialogs.folderMoveVisible = false"
        >取消</el-button
      >
      <el-button
        size="small"
        type="primary"
        :loading="dialogs.folderMoveSaving"
        data-testid="file-folder-move-submit"
        @click="submitMoveFolder"
      >
        确定
      </el-button>
    </template>
  </el-dialog>

  <el-dialog v-model="dialogs.fileRenameVisible" title="重命名文件" width="420px" destroy-on-close>
    <div v-if="dialogs.fileRenameError" class="dialog-error" data-testid="file-rename-error">
      {{ dialogs.fileRenameError }}
    </div>
    <el-input
      v-model="dialogs.fileRenameName"
      size="small"
      maxlength="255"
      placeholder="请输入文件名"
      data-testid="file-rename-input"
      @keyup.enter="submitRenameFile"
    />
    <template #footer>
      <el-button size="small" data-testid="file-rename-cancel" @click="dialogs.fileRenameVisible = false"
        >取消</el-button
      >
      <el-button
        size="small"
        type="primary"
        :loading="dialogs.fileRenameSaving"
        data-testid="file-rename-submit"
        @click="submitRenameFile"
      >
        保存
      </el-button>
    </template>
  </el-dialog>

  <el-dialog v-model="dialogs.fileMoveVisible" title="移动文件" width="420px" destroy-on-close>
    <div v-if="dialogs.fileMoveError" class="dialog-error" data-testid="file-move-error">
      {{ dialogs.fileMoveError }}
    </div>
    <el-select
      v-model="dialogs.fileMoveTargetId"
      size="small"
      class="dialog-select"
      placeholder="选择目标文件夹"
      data-testid="file-move-select"
    >
      <el-option v-for="option in userFolderOptions" :key="option.id" :label="option.label" :value="option.id" />
    </el-select>
    <p v-if="userFolderOptions.length === 0" class="file-dialog-hint">暂无可用的用户文件夹，请先新建文件夹。</p>
    <template #footer>
      <el-button size="small" data-testid="file-move-cancel" @click="dialogs.fileMoveVisible = false">取消</el-button>
      <el-button
        size="small"
        type="primary"
        :loading="dialogs.fileMoveSaving"
        data-testid="file-move-submit"
        @click="submitMoveFile"
      >
        确定
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.file-dialog-hint {
  margin: 0 0 8px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--lc-text-muted);
}
</style>
