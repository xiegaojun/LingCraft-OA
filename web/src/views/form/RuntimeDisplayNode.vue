<script setup lang="ts">
import { useSettingsStore } from '@/stores/settings';
import { cssToken } from '@/utils/theme-tokens';
import type { FormDisplayLayoutNode, FormWatermarkLayoutNode } from '@/types/api';
import { isExternalHttpUrl } from './display-config';

/**
 * 表单运行时展示/辅助类布局节点渲染：统计数值/链接/文字提示/水印/头像/描述列表/段落等。
 * 均为展示节点（不建业务列、不入记录入参）；颜色仅使用双主题 --lc-* 令牌。
 */
const props = defineProps<{
  node: FormDisplayLayoutNode;
  /** 当前记录/表单值（用于来源字段展示：中文大写金额/时长等） */
  values?: Record<string, unknown>;
  /** 用户脚本执行器（下拉菜单项点击事件复用表单运行时执行器） */
  scriptRunner?: (script: string, label: string) => Promise<boolean> | void;
}>();

const settings = useSettingsStore();

function watermarkFont(node: FormWatermarkLayoutNode): { color: string; fontSize: number } {
  // 读取响应式主题，切换主题时重新读取当前 --lc-text 令牌
  void settings.theme;
  return { color: cssToken('--lc-text'), fontSize: node.fontSize };
}

function linkTarget(href: string): string | undefined {
  return isExternalHttpUrl(href) ? '_blank' : undefined;
}
</script>

<template>
  <div v-if="node.type === 'statistic'" class="runtime-display-node runtime-statistic" data-testid="runtime-statistic">
    <el-statistic
      :title="node.title || undefined"
      :value="node.value"
      :precision="node.precision"
      :prefix="node.prefix || undefined"
      :suffix="node.suffix || undefined"
    />
  </div>

  <div v-else-if="node.type === 'link'" class="runtime-display-node runtime-link" data-testid="runtime-link">
    <el-link
      :type="node.linkType"
      :href="node.href"
      :underline="node.underline"
      :target="linkTarget(node.href)"
      :rel="linkTarget(node.href) ? 'noopener noreferrer' : undefined"
    >
      {{ node.content }}
    </el-link>
  </div>

  <div v-else-if="node.type === 'tooltip'" class="runtime-display-node runtime-tooltip" data-testid="runtime-tooltip">
    <el-tooltip :content="node.content" :placement="node.placement" :effect="node.effect">
      <span class="runtime-tooltip-text">{{ node.text }}</span>
    </el-tooltip>
  </div>

  <div
    v-else-if="node.type === 'watermark'"
    class="runtime-display-node runtime-watermark"
    data-testid="runtime-watermark"
    :style="{ opacity: node.opacity }"
  >
    <el-watermark :content="node.content" :font="watermarkFont(node)" :rotate="node.rotate" :gap="[node.gap, node.gap]">
      <div class="runtime-watermark-area" :style="{ height: `${node.height}px` }" />
    </el-watermark>
  </div>

  <div v-else-if="node.type === 'avatar'" class="runtime-display-node runtime-avatar" data-testid="runtime-avatar">
    <el-avatar :size="node.size" :shape="node.shape" :src="node.src || undefined">
      {{ node.text || '头像' }}
    </el-avatar>
  </div>

  <div v-else-if="node.type === 'descriptions'" class="runtime-display-node" data-testid="runtime-descriptions">
    <el-descriptions :title="node.title || undefined" :column="node.columns" :border="node.border">
      <el-descriptions-item v-for="(item, index) in node.items" :key="index" :label="item.label">
        {{ item.value }}
      </el-descriptions-item>
    </el-descriptions>
  </div>

  <p
    v-else-if="node.type === 'paragraph'"
    class="runtime-display-node runtime-paragraph"
    :style="{ textAlign: node.align }"
    data-testid="runtime-paragraph"
  >
    {{ node.content }}
  </p>
</template>

<style scoped>
.runtime-display-node {
  margin-bottom: 12px;
  color: var(--lc-text);
}

.runtime-statistic {
  padding: 12px;
  border: 1px solid var(--lc-border);
  border-radius: 10px;
  background: var(--lc-surface-sunken);
}

.runtime-link {
  display: flex;
  align-items: center;
}

.runtime-tooltip-text {
  display: inline-block;
  padding: 2px 0;
  border-bottom: 1px dashed var(--lc-border-strong);
  color: var(--lc-text);
  cursor: default;
}

.runtime-watermark-area {
  border: 1px dashed var(--lc-border);
  border-radius: 10px;
  background: var(--lc-surface-sunken);
}

.runtime-avatar {
  display: flex;
  align-items: center;
}

.runtime-paragraph {
  margin: 0 0 12px;
  color: var(--lc-text);
  line-height: 1.7;
  white-space: pre-line;
  word-break: break-word;
}
</style>
