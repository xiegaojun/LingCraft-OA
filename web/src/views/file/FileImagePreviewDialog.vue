<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Download, ZoomIn, ZoomOut } from '@element-plus/icons-vue';
import type { FileItem } from '@/types/api';

/**
 * 资源管理器图片大图预览弹窗：在当前页图片列表内上一张/下一张（首尾禁用）、
 * 缩放（50%–400%，点击百分比重置 100%，切换图片自动重置）、下载与 Esc/右上角关闭。
 */
const MIN_ZOOM = 50;
const MAX_ZOOM = 400;
const ZOOM_STEP = 25;

const props = defineProps<{
  modelValue: boolean;
  images: FileItem[];
  currentId: number | null;
}>();

const emit = defineEmits<{
  (event: 'update:modelValue', value: boolean): void;
  (event: 'update:currentId', id: number): void;
  (event: 'download', file: FileItem): void;
}>();

const zoom = ref(100);

const currentIndex = computed(() => props.images.findIndex((item) => item.id === props.currentId));
const currentFile = computed<FileItem | null>(() =>
  currentIndex.value >= 0 ? props.images[currentIndex.value] : null,
);
const canPrev = computed(() => currentIndex.value > 0);
const canNext = computed(() => currentIndex.value >= 0 && currentIndex.value < props.images.length - 1);
const imageStyle = computed(() => ({ transform: `scale(${zoom.value / 100})` }));

watch(
  () => props.currentId,
  () => {
    zoom.value = 100;
  },
);
watch(
  () => props.modelValue,
  (visible) => {
    if (visible) {
      zoom.value = 100;
    }
  },
);

function goPrev(): void {
  if (!canPrev.value) {
    return;
  }
  emit('update:currentId', props.images[currentIndex.value - 1].id);
}

function goNext(): void {
  if (!canNext.value) {
    return;
  }
  emit('update:currentId', props.images[currentIndex.value + 1].id);
}

function zoomOut(): void {
  zoom.value = Math.max(MIN_ZOOM, zoom.value - ZOOM_STEP);
}

function zoomIn(): void {
  zoom.value = Math.min(MAX_ZOOM, zoom.value + ZOOM_STEP);
}

function resetZoom(): void {
  zoom.value = 100;
}

function handleDownload(): void {
  if (currentFile.value) {
    emit('download', currentFile.value);
  }
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    :title="currentFile?.name ?? '图片预览'"
    width="min(920px, 88vw)"
    top="6vh"
    append-to-body
    :close-on-press-escape="true"
    class="file-image-preview-dialog"
    data-testid="file-image-preview-dialog"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="image-preview-body">
      <div class="image-preview-stage">
        <img
          v-if="currentFile"
          :src="currentFile.url"
          :alt="currentFile.name"
          :style="imageStyle"
          class="image-preview-img"
          data-testid="file-image-preview-img"
        />
      </div>
      <div class="image-preview-toolbar">
        <el-button size="small" :disabled="!canPrev" data-testid="file-image-preview-prev" @click="goPrev">
          上一张
        </el-button>
        <el-button
          size="small"
          :icon="ZoomOut"
          :disabled="zoom <= MIN_ZOOM"
          title="缩小"
          aria-label="缩小"
          data-testid="file-image-preview-zoom-out"
          @click="zoomOut"
        />
        <el-button size="small" title="重置缩放" data-testid="file-image-preview-zoom" @click="resetZoom">
          {{ zoom }}%
        </el-button>
        <el-button
          size="small"
          :icon="ZoomIn"
          :disabled="zoom >= MAX_ZOOM"
          title="放大"
          aria-label="放大"
          data-testid="file-image-preview-zoom-in"
          @click="zoomIn"
        />
        <el-button size="small" :disabled="!canNext" data-testid="file-image-preview-next" @click="goNext">
          下一张
        </el-button>
        <span class="image-preview-toolbar-spacer" />
        <el-button
          size="small"
          type="primary"
          :icon="Download"
          data-testid="file-image-preview-download"
          @click="handleDownload"
        >
          下载
        </el-button>
      </div>
    </div>
  </el-dialog>
</template>

<style scoped>
.image-preview-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.image-preview-stage {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 62vh;
  padding: 12px;
  overflow: auto;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-lg);
  background: var(--lc-surface-sunken);
}

.image-preview-img {
  max-width: 100%;
  max-height: 70vh;
  object-fit: contain;
  transform-origin: center center;
}

.image-preview-toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.image-preview-toolbar :deep(.el-button + .el-button) {
  margin-left: 0;
}

.image-preview-toolbar-spacer {
  flex: 1 1 auto;
}
</style>
