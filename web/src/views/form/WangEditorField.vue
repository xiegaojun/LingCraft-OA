<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, useAttrs, watch } from 'vue';
import WangEditor from 'wangeditor';
import { configureRichTextEditor, sanitizeRichTextHtml } from './wang-editor-config';
import { FORM_RUNTIME_KEY } from './runtime-context';

/**
 * 富文本字段共用组件（#144 / ADR-0031）：设计态 `fcEditor` 与运行时 `FcEditor` 均注册此组件，
 * 直接接入同版本 wangEditor v4，共用默认工具栏、平台图片上传与 DOMPurify 白名单；
 * 值保持旧 HTML 字符串/MEDIUMTEXT 口径，服务端仍按 ADR-0010 可信配置者模型原样保存。
 */
defineOptions({ name: 'WangEditorField', inheritAttrs: false });

const props = defineProps<{
  modelValue?: unknown;
  disabled?: boolean;
  placeholder?: string;
  config?: Record<string, unknown>;
  init?: (editor: WangEditor) => void;
  formCreateInject?: { rule?: { field?: string; title?: string } };
}>();

const emit = defineEmits<{
  (event: 'update:modelValue', value: string): void;
}>();

const attrs = useAttrs();
const ctx = inject(FORM_RUNTIME_KEY, null);
const rootRef = ref<HTMLElement | null>(null);
const isDisabled = computed(() => props.disabled === true || ctx?.state.readOnly === true);

const fieldName = computed(() => {
  const fromRule = props.formCreateInject?.rule?.field;
  if (fromRule) return String(fromRule);
  const testid = attrs['data-testid'];
  return typeof testid === 'string' && testid.startsWith('runtime-field-') ? testid.slice('runtime-field-'.length) : '';
});
const testid = computed(() =>
  typeof attrs['data-testid'] === 'string' ? attrs['data-testid'] : `runtime-field-${fieldName.value}`,
);

let editor: WangEditor | null = null;
let syncingFromModel = false;

function emitValue(): void {
  if (!editor || syncingFromModel) return;
  const html = sanitizeRichTextHtml(editor.txt.html() || '');
  emit('update:modelValue', html);
  const handler = attrs.onChange;
  if (typeof handler === 'function') {
    (handler as (next: string) => void)(html);
  }
}

function syncFromModel(): void {
  if (!editor) return;
  const next = sanitizeRichTextHtml(typeof props.modelValue === 'string' ? props.modelValue : '');
  if (editor.txt.html() === next) return;
  syncingFromModel = true;
  try {
    editor.txt.html(next);
  } finally {
    syncingFromModel = false;
  }
}

function applyDisabled(): void {
  if (!editor) return;
  if (isDisabled.value) editor.disable();
  else editor.enable();
}

onMounted(() => {
  const root = rootRef.value;
  if (!root) return;
  const instance = new WangEditor(root);
  configureRichTextEditor(instance);
  // 图片上传固定走平台文件接口，不允许自定义 config 或 init 钩子绕过
  const platformUploadImg = instance.config.customUploadImg;
  if (props.config) {
    for (const [key, value] of Object.entries(props.config)) {
      if (key !== 'customUploadImg') {
        (instance.config as unknown as Record<string, unknown>)[key] = value;
      }
    }
  }
  if (props.placeholder) instance.config.placeholder = props.placeholder;
  props.init?.(instance);
  instance.config.customUploadImg = platformUploadImg;
  instance.config.onchange = emitValue;
  instance.create();
  editor = instance;
  if (fieldName.value) {
    instance.$textElem.elems[0]?.setAttribute('data-testid', `runtime-richtext-${fieldName.value}`);
  }
  syncFromModel();
  applyDisabled();
});

onBeforeUnmount(() => {
  editor?.destroy();
  editor = null;
});

watch(
  () => props.modelValue,
  () => syncFromModel(),
);

watch(isDisabled, () => applyDisabled());
</script>

<template>
  <div ref="rootRef" class="lc-wang-editor" :class="{ 'is-disabled': isDisabled }" :data-testid="testid" />
</template>

<style scoped>
.lc-wang-editor {
  width: 100%;
  line-height: normal;
}

.lc-wang-editor :deep(.w-e-text-container) {
  border-color: var(--lc-border);
  background: var(--lc-surface);
  color: var(--lc-text);
}

.lc-wang-editor :deep(.w-e-text) {
  min-height: 80px;
  overflow-wrap: anywhere;
}

.lc-wang-editor.is-disabled {
  opacity: 0.6;
}
</style>
