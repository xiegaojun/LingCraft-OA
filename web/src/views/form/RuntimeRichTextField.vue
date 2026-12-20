<script setup lang="ts">
import { computed, onMounted, ref, useAttrs, watch } from 'vue';
import DOMPurify from 'dompurify';
import { useFormRuntimeContext } from './runtime-context';

/**
 * 富文本字段运行时适配（#59）：规则类型 `fcEditor` 以自定义组件薄封装接管，
 * 保持旧运行时 contenteditable 交互、MEDIUMTEXT HTML 值与 DOMPurify 清洗（回显与渲染前）。
 */
defineOptions({ name: 'RuntimeRichTextField', inheritAttrs: false });

const props = defineProps<{
  modelValue?: unknown;
  disabled?: boolean;
  formCreateInject?: { rule?: { field?: string; title?: string } };
}>();

const emit = defineEmits<{
  (event: 'update:modelValue', value: string): void;
}>();

const attrs = useAttrs();
const ctx = useFormRuntimeContext();
const contentRef = ref<HTMLElement | null>(null);

const fieldName = computed(() => String(props.formCreateInject?.rule?.field ?? ''));
const testid = computed(() =>
  typeof attrs['data-testid'] === 'string' ? attrs['data-testid'] : `runtime-field-${fieldName.value}`,
);
const isDisabled = computed(() => props.disabled === true || ctx.state.readOnly === true);
const placeholder = computed(() => {
  const field = ctx.fields.value[fieldName.value];
  return field?.placeholder || `请输入${field?.label ?? ''}`;
});

function safeHtml(content: string): string {
  return DOMPurify.sanitize(content);
}

function syncFromModel(force: boolean): void {
  const el = contentRef.value;
  if (!el) return;
  if (!force && document.activeElement === el) return;
  const next = typeof props.modelValue === 'string' ? safeHtml(props.modelValue) : '';
  if (el.innerHTML !== next) {
    el.innerHTML = next;
  }
}

onMounted(() => {
  syncFromModel(true);
});

watch(
  () => props.modelValue,
  () => syncFromModel(false),
);

function handleInput(event: Event): void {
  if (isDisabled.value) return;
  const target = event.target as HTMLElement | null;
  if (target) {
    emit('update:modelValue', target.innerHTML);
  }
}

function handleBlur(): void {
  const el = contentRef.value;
  const handler = attrs.onChange;
  if (typeof handler === 'function') {
    (handler as (next: string) => void)(el ? el.innerHTML : '');
  }
}
</script>

<template>
  <div class="runtime-richtext-wrap" :data-testid="testid">
    <div
      ref="contentRef"
      class="runtime-richtext"
      :class="{ 'is-disabled': isDisabled }"
      :contenteditable="isDisabled ? 'false' : 'true'"
      :data-testid="`runtime-richtext-${fieldName}`"
      :data-placeholder="placeholder"
      @input="handleInput"
      @blur="handleBlur"
    />
  </div>
</template>

<style scoped>
.runtime-richtext-wrap {
  width: 100%;
}

.runtime-richtext {
  min-height: 80px;
  padding: 6px 10px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-md, 6px);
  background: var(--lc-surface);
  color: var(--lc-text);
  outline: none;
  box-sizing: border-box;
  overflow-wrap: anywhere;
}

.runtime-richtext:focus {
  border-color: var(--lc-accent);
}

.runtime-richtext.is-disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
</style>
