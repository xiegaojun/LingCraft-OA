<script setup lang="ts">
import { useSettingsStore } from '@/stores/settings';
import { cssToken } from '@/utils/theme-tokens';
import { formatChineseAmount, formatDuration } from '@/utils/display-format';
import type {
  FormButtonStyle,
  FormChineseAmountLayoutNode,
  FormDisplayLayoutNode,
  FormDropdownItem,
  FormDurationLayoutNode,
  FormWatermarkLayoutNode,
} from '@/types/api';
import { isExternalHttpUrl } from './display-config';
import RuntimeBarcodeNode from './RuntimeBarcodeNode.vue';
import RuntimeMarkdownNode from './RuntimeMarkdownNode.vue';
import RuntimeQrcodeNode from './RuntimeQrcodeNode.vue';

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

function buttonType(style: FormButtonStyle): 'primary' | 'success' | 'warning' | 'danger' | 'info' | undefined {
  return style === 'default' ? undefined : style;
}

function runDropdownItem(item: FormDropdownItem): void {
  const script = item.events?.click;
  if (script && script.trim()) {
    void props.scriptRunner?.(script, `下拉菜单项「${item.label}」点击事件`);
  }
}

/** 读取来源字段的数值（记录值/表单值，支持数值字符串；缺失或非数值返回 null） */
function sourceNumber(source: string): number | null {
  if (!source) {
    return null;
  }
  const raw = props.values?.[source];
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw;
  }
  if (typeof raw === 'string' && raw.trim() !== '') {
    const parsed = Number(raw.trim());
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return null;
}

function chineseAmountText(node: FormChineseAmountLayoutNode): string {
  return formatChineseAmount(sourceNumber(node.source) ?? node.amount);
}

function durationText(node: FormDurationLayoutNode): string {
  return formatDuration(sourceNumber(node.source) ?? node.seconds);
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
      :underline="node.underline ? 'always' : 'never'"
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

  <div v-else-if="node.type === 'markdown'" class="runtime-display-node" data-testid="runtime-markdown-box">
    <div v-if="node.title" class="runtime-media-title">{{ node.title }}</div>
    <RuntimeMarkdownNode :content="node.content" />
  </div>

  <RuntimeBarcodeNode
    v-else-if="node.type === 'barcode'"
    :content="node.content"
    :format="node.format"
    :width="node.width"
    :height="node.height"
    :show-text="node.showText"
  />

  <RuntimeQrcodeNode v-else-if="node.type === 'qrcode'" :content="node.content" :size="node.size" :level="node.level" />

  <div v-else-if="node.type === 'audio'" class="runtime-display-node runtime-media" data-testid="runtime-audio">
    <div v-if="node.title" class="runtime-media-title">{{ node.title }}</div>
    <div v-if="!node.src" class="runtime-media-placeholder" data-testid="runtime-media-placeholder">未配置地址</div>
    <audio
      v-else
      :src="node.src"
      :autoplay="node.autoplay"
      :loop="node.loop"
      controls
      preload="metadata"
      class="runtime-audio-player"
      data-testid="runtime-audio-player"
    />
  </div>

  <div v-else-if="node.type === 'video'" class="runtime-display-node runtime-media" data-testid="runtime-video">
    <div v-if="node.title" class="runtime-media-title">{{ node.title }}</div>
    <div v-if="!node.src" class="runtime-media-placeholder" data-testid="runtime-media-placeholder">未配置地址</div>
    <video
      v-else
      :src="node.src"
      :poster="node.poster || undefined"
      :width="node.width"
      :height="node.height"
      :controls="node.controls"
      :autoplay="node.autoplay"
      :muted="node.muted"
      :loop="node.loop"
      class="runtime-video-player"
      data-testid="runtime-video-player"
    />
  </div>

  <div
    v-else-if="node.type === 'iframe'"
    class="runtime-display-node runtime-iframe-box"
    data-testid="runtime-iframe-box"
  >
    <div v-if="node.title" class="runtime-media-title">{{ node.title }}</div>
    <div v-if="!node.src" class="runtime-media-placeholder" data-testid="runtime-media-placeholder">未配置地址</div>
    <iframe
      v-else
      :src="node.src"
      :title="node.title || '内嵌页面'"
      :allowfullscreen="node.allowFullscreen"
      :style="{ height: `${node.height}px` }"
      class="runtime-iframe"
      data-testid="runtime-iframe"
      loading="lazy"
      referrerpolicy="no-referrer"
    />
  </div>

  <div
    v-else-if="node.type === 'dropdown'"
    class="runtime-display-node runtime-dropdown"
    data-testid="runtime-dropdown"
  >
    <el-dropdown :trigger="node.trigger">
      <el-button :type="buttonType(node.buttonStyle)" data-testid="runtime-dropdown-trigger">
        {{ node.label }}
      </el-button>
      <template #dropdown>
        <el-dropdown-menu>
          <el-dropdown-item
            v-for="(item, index) in node.items"
            :key="index"
            :disabled="item.disabled"
            :data-testid="`runtime-dropdown-item-${index}`"
            @click="runDropdownItem(item)"
          >
            {{ item.label }}
          </el-dropdown-item>
        </el-dropdown-menu>
      </template>
    </el-dropdown>
  </div>

  <div
    v-else-if="node.type === 'chineseAmount'"
    class="runtime-display-node runtime-calc-item"
    data-testid="runtime-chinese-amount"
  >
    <span class="runtime-calc-label">{{ node.title || '中文大写金额' }}</span>
    <span class="runtime-calc-value" data-testid="runtime-chinese-amount-text">{{ chineseAmountText(node) }}</span>
  </div>

  <div
    v-else-if="node.type === 'duration'"
    class="runtime-display-node runtime-calc-item"
    data-testid="runtime-duration"
  >
    <span class="runtime-calc-label">{{ node.title || '时长' }}</span>
    <span class="runtime-calc-value" data-testid="runtime-duration-text">{{ durationText(node) }}</span>
  </div>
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

.runtime-watermark {
  width: 100%;
  min-width: 0;
  flex: 1 1 100%;
  box-sizing: border-box;
}

.runtime-watermark-area {
  width: 100%;
  box-sizing: border-box;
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

.runtime-media {
  padding: 12px;
  border: 1px solid var(--lc-border);
  border-radius: 10px;
  background: var(--lc-surface-sunken);
}

.runtime-media-title {
  margin-bottom: 8px;
  color: var(--lc-text);
  font-size: 13px;
  font-weight: 600;
}

.runtime-media-placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 64px;
  border: 1px dashed var(--lc-border);
  border-radius: var(--lc-radius-sm);
  color: var(--lc-text-muted);
  font-size: 13px;
}

.runtime-audio-player {
  display: block;
  width: 100%;
  max-width: 480px;
}

.runtime-video-player {
  display: block;
  max-width: 100%;
  border-radius: var(--lc-radius-sm);
  background: var(--lc-surface-sunken);
}

.runtime-iframe-box {
  padding: 12px;
  border: 1px solid var(--lc-border);
  border-radius: 10px;
  background: var(--lc-surface-sunken);
}

.runtime-iframe {
  display: block;
  width: 100%;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-sm);
  background: var(--lc-surface);
}

.runtime-dropdown {
  display: flex;
  align-items: center;
}

.runtime-calc-item {
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding: 8px 12px;
  border: 1px solid var(--lc-border);
  border-radius: 10px;
  background: var(--lc-surface-sunken);
}

.runtime-calc-label {
  color: var(--lc-text-muted);
  font-size: 12px;
}

.runtime-calc-value {
  color: var(--lc-text-strong);
  font-size: 14px;
  font-weight: 600;
  word-break: break-word;
}
</style>
