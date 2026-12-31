<script setup lang="ts">
import MermaidChart from '@/components/charts/MermaidChart.vue';
import type { FormMermaidLayoutNode } from '@/types/api';

/**
 * 表单运行时 Mermaid 图表节点：卡片标题 + 共享 MermaidChart（动态加载、securityLevel strict、
 * 非法源码错误态、主题 auto 跟随双主题切换重绘）。
 */
defineProps<{ node: FormMermaidLayoutNode }>();
</script>

<template>
  <div
    class="runtime-mermaid-node"
    :data-testid="`runtime-mermaid-${node.diagramType}`"
    :data-diagram-type="node.diagramType"
  >
    <div v-if="node.title" class="runtime-mermaid-title">{{ node.title }}</div>
    <MermaidChart :source="node.content" :config="node.config" :theme="node.theme" />
  </div>
</template>

<style scoped>
.runtime-mermaid-node {
  margin-bottom: 14px;
  padding: 12px;
  border: 1px solid var(--lc-border);
  border-radius: 10px;
  background: var(--lc-surface-sunken);
  overflow: hidden;
}

.runtime-mermaid-title {
  margin-bottom: 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--lc-text);
}
</style>
