<script setup lang="ts">
import type { MenuItem } from '@/types/api';
import PlaceholderView from './PlaceholderView.vue';

/**
 * 窗口内容入口：按菜单渲染对应页面。
 * 本票（#3）所有内置菜单先渲染占位页面；后续票按内容类型 / 内置模块 code 替换为真实页面
 * （外链 → iframe，表单 → 录入页，视图 → 列表页，看板 → 看板页）。
 */
defineProps<{
  menu: MenuItem;
}>();
</script>

<template>
  <PlaceholderView :menu="menu" />
</template>
