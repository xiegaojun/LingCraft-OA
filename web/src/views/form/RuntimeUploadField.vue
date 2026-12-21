<script setup lang="ts">
import { computed, useAttrs } from 'vue';
import { uploadFormFieldFile } from '@/api/forms';
import { useFormRuntimeContext } from './runtime-context';

/**
 * 上传字段运行时适配（#59）：规则类型仍为原生 `upload`，运行时以自定义组件接管：
 * 值保持旧记录格式 `{ id, name, url }[]`；文件接入文件域「业务文件」日期归档（source=business，带认证头）。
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
  <div class="runtime-upload" :data-testid="testid">
    <el-upload
      v-if="!isDisabled"
      :show-file-list="false"
      :http-request="(options: UploadRequestOptions) => handleUploadRequest(options)"
      multiple
      :data-testid="`runtime-upload-trigger-${fieldName}`"
    >
      <el-button size="small" data-testid="runtime-upload-button">选择文件</el-button>
    </el-upload>
    <ul class="runtime-upload-list">
      <li
        v-for="file in uploadedFiles"
        :key="file.id"
        class="runtime-upload-item"
        :data-testid="`runtime-upload-item-${fieldName}-${file.id}`"
      >
        <a :href="file.url || undefined" target="_blank" rel="noopener" class="runtime-upload-link">{{
          file.name || `文件 #${file.id}`
        }}</a>
        <el-button
          v-if="!isDisabled"
          size="small"
          link
          type="danger"
          :data-testid="`runtime-upload-remove-${fieldName}-${file.id}`"
          @click="removeUploadedFile(file.id)"
        >
          移除
        </el-button>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.runtime-upload {
  width: 100%;
}

.runtime-upload-list {
  margin: 6px 0 0;
  padding: 0;
  list-style: none;
}

.runtime-upload-item {
  display: flex;
  align-items: center;
  gap: 8px;
  line-height: 24px;
}

.runtime-upload-link {
  color: var(--lc-accent);
  text-decoration: none;
}
</style>
