<script setup lang="ts">
import { ref } from 'vue';
import type { MenuItem } from '@/types/api';

const props = defineProps<{
  menu: MenuItem;
}>();

// 组件内部临时数据：点击「刷新」会重新挂载本组件，计数归零（用于验证刷新重置数据）
const count = ref(0);
</script>

<template>
  <div class="menu-placeholder" data-testid="window-placeholder" :data-menu-code="props.menu.code ?? ''">
    <h2 class="menu-placeholder-title">{{ props.menu.name }}</h2>
    <p class="menu-placeholder-desc">「{{ props.menu.name }}」模块将在后续版本开放，当前为占位页面。</p>
    <p class="menu-placeholder-meta">
      菜单标识：{{ props.menu.code ?? props.menu.id }} · 内容类型：{{ props.menu.contentType }}
    </p>
    <div class="menu-placeholder-actions">
      <span data-testid="placeholder-count">临时数据：{{ count }}</span>
      <el-button size="small" data-testid="placeholder-increment" @click="count += 1">+1</el-button>
    </div>
  </div>
</template>
