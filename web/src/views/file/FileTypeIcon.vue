<script setup lang="ts">
import { computed } from 'vue';
import { fileIconKind, fileIconSvg, type FileIconKind } from '@/utils/svg-icons';

/**
 * 文件类型图标（v5 票 #76）：彩色扁平折角纸 / 扁平双色文件夹内联 SVG。
 * 可直接指定 kind（如 folder），否则按 name + mime 判定文件种类；size 为渲染像素尺寸（决定笔画补偿与办公缩写/符号切换）。
 * 造型/色板对齐样例 docs/design/v5-samples/icons.html，替换原 Element 图标映射。
 */
const props = withDefaults(
  defineProps<{
    kind?: FileIconKind;
    name?: string;
    mime?: string;
    size?: number;
  }>(),
  { kind: undefined, name: '', mime: '', size: 24 },
);

const resolvedKind = computed<FileIconKind>(() => props.kind ?? fileIconKind(props.name, props.mime));
const markup = computed(() => fileIconSvg(resolvedKind.value, props.size));
const boxStyle = computed(() => ({ width: `${props.size}px`, height: `${props.size}px` }));
</script>

<template>
  <span
    class="file-type-icon"
    :class="`is-${resolvedKind}`"
    :style="boxStyle"
    :data-file-kind="resolvedKind"
    data-testid="file-type-icon"
    aria-hidden="true"
    v-html="markup"
  ></span>
</template>

<style scoped>
.file-type-icon {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  line-height: 1;
}

.file-type-icon :deep(svg) {
  display: block;
  width: 100%;
  height: 100%;
}
</style>
