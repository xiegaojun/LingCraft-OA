<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { elementIconComponent, normalizeMenuIconType } from '@/utils/menu-icons';
import { appIconSvg } from '@/utils/svg-icons';
import type { MenuIconType } from '@/types/api';

/** 菜单图标统一渲染：文字/emoji、Element Plus 图标组件、扁平彩色 SVG 图标或文件域图片；尺寸随父容器 font-size */
const props = defineProps<{
  icon: string;
  iconType?: MenuIconType;
}>();

const type = computed<MenuIconType>(() => normalizeMenuIconType(props.iconType));
const ElementIcon = computed(() => (type.value === 'element' ? elementIconComponent(props.icon) : null));

/**
 * 扁平彩色 SVG 图标按渲染像素尺寸选择笔画补偿与简化字形（对齐样例尺寸矩阵）。
 * 用 ResizeObserver 测量容器实际像素宽度，主题/尺寸变化时重新生成内联 SVG。
 */
const svgEl = ref<HTMLElement | null>(null);
const measuredSize = ref(24);
let observer: ResizeObserver | null = null;

const svgMarkup = computed(() => (type.value === 'svg' ? appIconSvg(props.icon, measuredSize.value) : ''));

watch(
  svgEl,
  (el) => {
    observer?.disconnect();
    observer = null;
    if (!el) {
      return;
    }
    const initial = el.getBoundingClientRect().width;
    if (initial > 0) {
      measuredSize.value = Math.round(initial);
    }
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver((entries) => {
        const width = entries[0]?.contentRect.width ?? 0;
        if (width > 0) {
          measuredSize.value = Math.round(width);
        }
      });
      observer.observe(el);
    }
  },
  { flush: 'post' },
);

onBeforeUnmount(() => {
  observer?.disconnect();
  observer = null;
});
</script>

<template>
  <el-icon
    v-if="type === 'element'"
    class="lc-menu-icon lc-menu-icon-element"
    data-testid="menu-icon"
    data-icon-type="element"
    :data-icon-name="icon"
    aria-hidden="true"
  >
    <component :is="ElementIcon" v-if="ElementIcon" />
    <span v-else class="lc-menu-icon-fallback">{{ icon.slice(0, 1) }}</span>
  </el-icon>
  <span
    v-else-if="type === 'svg'"
    ref="svgEl"
    class="lc-menu-icon lc-menu-icon-svg"
    data-testid="menu-icon"
    data-icon-type="svg"
    :data-icon-name="icon"
    aria-hidden="true"
    v-html="svgMarkup"
  ></span>
  <img
    v-else-if="type === 'image'"
    class="lc-menu-icon lc-menu-icon-image"
    data-testid="menu-icon"
    data-icon-type="image"
    :src="icon"
    alt=""
    draggable="false"
  />
  <span v-else class="lc-menu-icon lc-menu-icon-text" data-testid="menu-icon" data-icon-type="text">{{ icon }}</span>
</template>

<style scoped>
.lc-menu-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  line-height: 1;
  font-style: normal;
}

.lc-menu-icon-element {
  font-size: 1em;
  color: inherit;
}

.lc-menu-icon-svg {
  width: 1em;
  height: 1em;
}

.lc-menu-icon-svg :deep(svg) {
  display: block;
  width: 100%;
  height: 100%;
}

.lc-menu-icon-image {
  width: 1em;
  height: 1em;
  object-fit: contain;
  border-radius: 0.18em;
}

.lc-menu-icon-fallback {
  font-size: 0.8em;
}
</style>
