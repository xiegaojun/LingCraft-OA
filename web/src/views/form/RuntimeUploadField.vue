<script setup lang="ts">
import { computed, ref, useAttrs } from 'vue';
import { ElImageViewer } from 'element-plus';
import { uploadFormFieldFile } from '@/api/forms';
import FileTypeIcon from '@/views/file/FileTypeIcon.vue';
import { fileIconKind, type FileIconKind } from '@/utils/svg-icons';
import { useFormRuntimeContext } from './runtime-context';

/**
 * 上传字段运行时适配（#59 / #116）：规则类型仍为原生 `upload`，运行时固定为 picture-card 卡片网格：
 * - 值保持旧记录格式 `{ id, name, url }[]`，文件接入文件域「业务文件」日期归档（source=business，带认证头）；
 * - 图片按 URL 显示缩略图（点击大图预览，另提供新窗口打开）；非图片复用文件管理的文件类型彩色图标 + 文件名；
 * - 可编辑态卡片可移除、网格末尾「+」上传卡片；只读/禁用态仅展示卡片；不再读取 list-type 配置。
 */
defineOptions({ name: 'RuntimeUploadField', inheritAttrs: false });

const props = defineProps<{
  modelValue?: unknown;
  disabled?: boolean;
  formCreateInject?: { rule?: { field?: string } };
}>();

const emit = defineEmits<{
  (event: 'update:modelValue', value: Array<{ id: number; name: string; url: string }>): void;
}>();

const attrs = useAttrs();
const ctx = useFormRuntimeContext();

interface UploadedFile {
  id: number;
  name: string;
  url: string;
}

interface UploadRequestOptions {
  file: File;
  onSuccess?: (response: unknown) => void;
  onError?: (error: Error) => void;
}

const previewIndex = ref<number | null>(null);
/** 缩略图加载失败的文件 id（回退显示文件类型图标，避免破图） */
const failedThumbIds = ref<Set<number>>(new Set());

const fieldName = computed(() => String(props.formCreateInject?.rule?.field ?? ''));
const testid = computed(() =>
  typeof attrs['data-testid'] === 'string' ? attrs['data-testid'] : `runtime-field-${fieldName.value}`,
);
const isDisabled = computed(() => props.disabled === true || ctx.state.readOnly === true);
const uploadedFiles = computed<UploadedFile[]>(() => {
  const value = props.modelValue;
  return Array.isArray(value)
    ? value
        .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
        .map((item) => ({ id: Number(item.id), name: String(item.name ?? ''), url: String(item.url ?? '') }))
    : [];
});
const imageFiles = computed(() => uploadedFiles.value.filter((file) => fileKindOf(file) === 'image' && file.url));

function displayName(file: UploadedFile): string {
  return file.name || `文件 #${file.id}`;
}

function fileKindOf(file: UploadedFile): FileIconKind {
  return fileIconKind(file.name, '');
}

function showThumbnail(file: UploadedFile): boolean {
  return fileKindOf(file) === 'image' && Boolean(file.url) && !failedThumbIds.value.has(file.id);
}

function handleThumbError(fileId: number): void {
  failedThumbIds.value = new Set(failedThumbIds.value).add(fileId);
}

function openImagePreview(file: UploadedFile): void {
  const index = imageFiles.value.findIndex((item) => item.id === file.id);
  if (index >= 0) {
    previewIndex.value = index;
  }
}

function notifyChange(value: UploadedFile[]): void {
  const handler = attrs.onChange;
  if (typeof handler === 'function') {
    (handler as (next: UploadedFile[]) => void)(value);
  }
}

async function handleUploadRequest(options: UploadRequestOptions): Promise<void> {
  try {
    const uploaded = await uploadFormFieldFile(options.file);
    const current = [...uploadedFiles.value];
    for (const item of uploaded) {
      if (!current.some((existing) => existing.id === item.id)) {
        current.push(item);
      }
    }
    emit('update:modelValue', current);
    notifyChange(current);
    options.onSuccess?.(uploaded);
  } catch (error) {
    options.onError?.(error instanceof Error ? error : new Error('上传失败'));
  }
}

function removeUploadedFile(fileId: number): void {
  const next = uploadedFiles.value.filter((item) => item.id !== fileId);
  emit('update:modelValue', next);
  notifyChange(next);
}
</script>

<template>
  <div class="runtime-upload" :class="{ 'is-readonly': isDisabled }" :data-testid="testid">
    <div class="runtime-upload-grid" data-testid="runtime-upload" role="list">
      <div
        v-for="file in uploadedFiles"
        :key="file.id"
        class="runtime-upload-item"
        :class="showThumbnail(file) ? 'is-image' : 'is-file'"
        role="listitem"
        :data-file-kind="fileKindOf(file)"
        :data-testid="`runtime-upload-item-${fieldName}-${file.id}`"
      >
        <template v-if="showThumbnail(file)">
          <button
            type="button"
            class="runtime-upload-thumb"
            :title="displayName(file)"
            :aria-label="`预览 ${displayName(file)}`"
            :data-testid="`runtime-upload-preview-${fieldName}-${file.id}`"
            @click="openImagePreview(file)"
          >
            <img
              :src="file.url"
              :alt="displayName(file)"
              loading="lazy"
              class="runtime-upload-thumb-img"
              data-testid="runtime-upload-thumb"
              @error="handleThumbError(file.id)"
            />
          </button>
          <a
            :href="file.url || undefined"
            target="_blank"
            rel="noopener"
            class="runtime-upload-open"
            :title="`新窗口打开 ${displayName(file)}`"
            :aria-label="`新窗口打开 ${displayName(file)}`"
            :data-testid="`runtime-upload-open-${fieldName}-${file.id}`"
          >
            <span aria-hidden="true">↗</span>
          </a>
        </template>
        <a
          v-else
          :href="file.url || undefined"
          target="_blank"
          rel="noopener"
          class="runtime-upload-file"
          :title="displayName(file)"
          :data-testid="`runtime-upload-file-${fieldName}-${file.id}`"
        >
          <FileTypeIcon :name="file.name" :size="36" />
          <span class="runtime-upload-file-name" :title="displayName(file)">{{ displayName(file) }}</span>
        </a>
        <button
          v-if="!isDisabled"
          type="button"
          class="runtime-upload-remove"
          :title="`移除 ${displayName(file)}`"
          :aria-label="`移除 ${displayName(file)}`"
          :data-testid="`runtime-upload-remove-${fieldName}-${file.id}`"
          @click="removeUploadedFile(file.id)"
        >
          <span aria-hidden="true">×</span>
        </button>
      </div>

      <el-upload
        v-if="!isDisabled"
        class="runtime-upload-trigger"
        :show-file-list="false"
        :http-request="(options: UploadRequestOptions) => handleUploadRequest(options)"
        multiple
        :data-testid="`runtime-upload-trigger-${fieldName}`"
      >
        <button
          type="button"
          class="runtime-upload-add"
          title="上传文件"
          aria-label="上传文件"
          data-testid="runtime-upload-button"
        >
          <span class="runtime-upload-add-icon" aria-hidden="true">+</span>
          <span class="runtime-upload-add-text">上传</span>
        </button>
      </el-upload>
    </div>

    <ElImageViewer
      v-if="previewIndex !== null"
      :url-list="imageFiles.map((file) => file.url)"
      :initial-index="previewIndex"
      teleported
      hide-on-click-modal
      @close="previewIndex = null"
    />
  </div>
</template>

<style scoped>
.runtime-upload {
  width: 100%;
}

.runtime-upload-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: flex-start;
}

.runtime-upload-item,
.runtime-upload-trigger {
  width: 104px;
  height: 104px;
}

.runtime-upload-item {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  overflow: hidden;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius);
  background: var(--lc-surface);
  color: var(--lc-text);
}

.runtime-upload-item.is-image {
  background: var(--lc-surface-sunken);
}

.runtime-upload-thumb {
  display: block;
  width: 100%;
  height: 100%;
  padding: 0;
  border: 0;
  background: var(--lc-surface-sunken);
  cursor: zoom-in;
}

.runtime-upload-thumb-img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.runtime-upload-open {
  position: absolute;
  top: 4px;
  left: 4px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: 1px solid var(--lc-border-strong);
  border-radius: var(--lc-radius-sm);
  background: var(--lc-surface-raised);
  color: var(--lc-text-2);
  font-size: 13px;
  line-height: 1;
  text-decoration: none;
}

.runtime-upload-open:hover {
  border-color: var(--lc-signal);
  color: var(--lc-text-strong);
}

.runtime-upload-file {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  padding: 8px 6px;
  color: var(--lc-text);
  text-decoration: none;
}

.runtime-upload-file-name {
  max-width: 100%;
  overflow: hidden;
  color: var(--lc-text-2);
  font-size: 12px;
  line-height: 1.3;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.runtime-upload-file:hover .runtime-upload-file-name {
  color: var(--lc-text);
}

.runtime-upload-remove {
  position: absolute;
  top: 4px;
  right: 4px;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 1px solid var(--lc-border-strong);
  border-radius: 50%;
  background: var(--lc-surface-raised);
  color: var(--lc-text-2);
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
}

.runtime-upload-remove:hover {
  border-color: var(--lc-danger);
  color: var(--lc-danger);
}

.runtime-upload-thumb:focus-visible,
.runtime-upload-open:focus-visible,
.runtime-upload-file:focus-visible,
.runtime-upload-remove:focus-visible,
.runtime-upload-add:focus-visible {
  outline: 2px solid var(--lc-signal);
  outline-offset: 2px;
}

.runtime-upload-trigger {
  display: block;
}

.runtime-upload-trigger :deep(.el-upload) {
  display: block;
  width: 100%;
  height: 100%;
  border: 0;
  background: transparent;
}

.runtime-upload-add {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  padding: 0;
  border: 1px dashed var(--lc-border-strong);
  border-radius: var(--lc-radius);
  background: var(--lc-surface-sunken);
  color: var(--lc-text-2);
  cursor: pointer;
}

.runtime-upload-add:hover {
  border-color: var(--lc-signal);
  color: var(--lc-text);
}

.runtime-upload-add-icon {
  font-size: 22px;
  font-weight: 300;
  line-height: 1;
}

.runtime-upload-add-text {
  font-size: 12px;
  line-height: 1.2;
}
</style>
