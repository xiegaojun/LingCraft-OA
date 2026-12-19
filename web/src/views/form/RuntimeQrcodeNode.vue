<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import QRCode from 'qrcode';
import { useSettingsStore } from '@/stores/settings';
import { cssToken } from '@/utils/theme-tokens';
import type { FormQrcodeLevel } from '@/types/api';

/**
 * 表单运行时二维码节点（qrCodeBox）：qrcode 生成 data URL 图片；扫码头使用 --lc-code-* 令牌保持深码浅底；
 * 主题切换时重新生成；生成失败显示错误态不崩溃。
 */
const props = defineProps<{ content: string; size: number; level: FormQrcodeLevel }>();

const dataUrl = ref('');
const error = ref('');
const settings = useSettingsStore();

const state = computed(() => {
  if (error.value) {
    return 'error';
  }
  return dataUrl.value ? 'ready' : 'loading';
});

async function render(): Promise<void> {
  try {
    void settings.theme;
    dataUrl.value = await QRCode.toDataURL(props.content, {
      width: props.size,
      margin: 1,
      errorCorrectionLevel: props.level,
      color: { dark: cssToken('--lc-code-dark'), light: cssToken('--lc-code-light') },
    });
    error.value = '';
  } catch (err) {
    dataUrl.value = '';
    error.value = err instanceof Error ? err.message : '二维码生成失败';
  }
}

onMounted(() => {
  void render();
});

watch(
  () => [props.content, props.size, props.level, settings.theme],
  () => {
    void render();
  },
);
</script>

<template>
  <div class="runtime-qrcode-node" data-testid="runtime-qrcode" :data-qrcode-state="state">
    <img
      v-if="dataUrl"
      :src="dataUrl"
      :width="size"
      :height="size"
      :alt="content"
      class="runtime-qrcode-image"
      data-testid="runtime-qrcode-image"
    />
    <div v-else-if="error" class="runtime-qrcode-error" data-testid="runtime-qrcode-error">
      二维码生成失败：{{ error }}
    </div>
  </div>
</template>

<style scoped>
.runtime-qrcode-node {
  display: inline-flex;
  align-items: center;
  margin-bottom: 12px;
  padding: 8px;
  border: 1px solid var(--lc-border);
  border-radius: 10px;
  background: var(--lc-surface-sunken);
}

.runtime-qrcode-image {
  display: block;
  max-width: 100%;
  border-radius: var(--lc-radius-sm);
}

.runtime-qrcode-error {
  color: var(--lc-danger);
  font-size: 12px;
}
</style>
