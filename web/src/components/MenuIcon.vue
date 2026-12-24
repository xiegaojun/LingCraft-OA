<script setup lang="ts">
import { computed } from 'vue';
import { elementIconComponent, normalizeMenuIconType } from '@/utils/menu-icons';
import type { MenuIconType } from '@/types/api';

/** 菜单图标统一渲染：文字/emoji、Element Plus 图标组件或文件域图片；尺寸随父容器 font-size */
const props = defineProps<{
  icon: string;
  iconType?: MenuIconType;
}>();

const type = computed<MenuIconType>(() => normalizeMenuIconType(props.iconType));
const ElementIcon = computed(() => (type.value === 'element' ? elementIconComponent(props.icon) : null));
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
