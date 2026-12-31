<script setup lang="ts">
import { computed } from 'vue';
import DOMPurify from 'dompurify';
import { marked } from 'marked';

const props = defineProps<{ content: string }>();

/** Markdown → HTML 后经 DOMPurify 清洗（移除 script/iframe/事件属性/javascript: 链接等），防 XSS */
const html = computed(() => DOMPurify.sanitize(marked.parse(props.content, { async: false }) as string));
</script>

<template>
  <!-- eslint-disable-next-line vue/no-v-html -->
  <div class="runtime-markdown" data-testid="runtime-markdown" v-html="html" />
</template>

<style scoped>
.runtime-markdown {
  color: var(--lc-text);
  font-size: 13px;
  line-height: 1.7;
  word-break: break-word;
}

.runtime-markdown :deep(h1),
.runtime-markdown :deep(h2),
.runtime-markdown :deep(h3),
.runtime-markdown :deep(h4) {
  margin: 0.6em 0 0.4em;
  color: var(--lc-text-strong);
  font-weight: 600;
  line-height: 1.4;
}

.runtime-markdown :deep(h1) {
  font-size: 20px;
}

.runtime-markdown :deep(h2) {
  font-size: 17px;
}

.runtime-markdown :deep(h3) {
  font-size: 15px;
}

.runtime-markdown :deep(p) {
  margin: 0.4em 0;
}

.runtime-markdown :deep(a) {
  color: var(--lc-brand);
}

.runtime-markdown :deep(code) {
  padding: 1px 5px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-sm);
  background: var(--lc-surface-sunken);
  font-family: Consolas, 'Courier New', monospace;
  font-size: 12px;
}

.runtime-markdown :deep(pre) {
  padding: 10px 12px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius);
  background: var(--lc-surface-sunken);
  overflow-x: auto;
}

.runtime-markdown :deep(pre code) {
  padding: 0;
  border: 0;
  background: transparent;
}

.runtime-markdown :deep(blockquote) {
  margin: 0.5em 0;
  padding: 2px 12px;
  border-left: 3px solid var(--lc-border-strong);
  color: var(--lc-text-muted);
}

.runtime-markdown :deep(table) {
  border-collapse: collapse;
  margin: 0.5em 0;
}

.runtime-markdown :deep(th),
.runtime-markdown :deep(td) {
  padding: 6px 10px;
  border: 1px solid var(--lc-border);
}

.runtime-markdown :deep(ul),
.runtime-markdown :deep(ol) {
  margin: 0.4em 0;
  padding-left: 1.4em;
}

.runtime-markdown :deep(img) {
  max-width: 100%;
}

.runtime-markdown :deep(hr) {
  border: 0;
  border-top: 1px solid var(--lc-border);
}
</style>
