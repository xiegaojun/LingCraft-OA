<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { defaultEventScript, validateEventScriptSyntax, type EventConfigDefinition } from '@/utils/event-script';

/**
 * 共享事件配置弹窗（form-create-designer 风格：左侧事件列表 + 右侧代码编辑器）：
 * - 事件列表由调用方传入（如自定义按钮仅 click → 点击事件 / onClick）；
 * - 代码为函数源码 `function onClick($inject){...}`（允许 async），`$inject` 注入 `{ api, ctx }`；
 * - 保存时仅做语法与函数形式校验（不执行），错误留在弹窗内提示并阻止关闭；
 * - 本组件不感知宿主业务，可供视图/表单设计器复用（见 components/event-config/index.ts 导出）。
 */
const props = defineProps<{
  /** 弹窗可见性（v-model） */
  modelValue: boolean;
  /** 弹窗标题 */
  title: string;
  /** 事件定义列表（事件名 / 显示名 / 函数名） */
  events: EventConfigDefinition[];
  /** 事件名 → 函数源码（保存时仅保留有效事件） */
  value: Record<string, string>;
}>();

const emit = defineEmits<{
  'update:modelValue': [visible: boolean];
  save: [events: Record<string, string>];
}>();

const activeEvent = ref(props.events[0]?.name ?? 'click');
const draft = reactive<Record<string, string>>({});
const error = ref('');

const activeDefinition = computed<EventConfigDefinition>(
  () =>
    props.events.find((item) => item.name === activeEvent.value) ??
    props.events[0] ?? {
      name: 'click',
      label: '点击事件',
      functionName: 'onClick',
    },
);

function resetDraft(): void {
  for (const key of Object.keys(draft)) {
    delete draft[key];
  }
  for (const def of props.events) {
    draft[def.name] = props.value?.[def.name] ?? '';
  }
  activeEvent.value = props.events[0]?.name ?? 'click';
  error.value = '';
}

watch(
  () => props.modelValue,
  (visible) => {
    if (visible) {
      resetDraft();
    }
  },
  { immediate: true },
);

function insertTemplate(): void {
  const name = activeEvent.value;
  if (!(draft[name] ?? '').trim()) {
    draft[name] = defaultEventScript(activeDefinition.value.functionName);
  }
}

function handleSave(): void {
  error.value = '';
  const result: Record<string, string> = {};
  for (const def of props.events) {
    const code = (draft[def.name] ?? '').trim();
    if (code === '') {
      continue;
    }
    const invalid = validateEventScriptSyntax(code, def.functionName);
    if (invalid) {
      activeEvent.value = def.name;
      error.value = `${def.label}：${invalid}`;
      ElMessage.error(error.value);
      return;
    }
    result[def.name] = code;
  }
  emit('save', result);
  emit('update:modelValue', false);
}

function handleCancel(): void {
  emit('update:modelValue', false);
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    :title="title"
    width="760px"
    append-to-body
    :close-on-click-modal="false"
    class="event-config-dialog"
    data-testid="event-config-dialog"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="event-config" data-testid="event-config">
      <p class="event-config-hint">
        脚本在用户浏览器中执行，保存时仅做语法校验（不执行）；代码写作
        <code>function {{ activeDefinition.functionName }}($inject){...}</code>（支持 async/await），<code
          >$inject</code
        >
        注入 <code>{ api, ctx }</code>（api 为运行时动作 API，ctx 为只读上下文）。
      </p>
      <div class="event-config-body">
        <ul class="event-config-list" data-testid="event-config-list">
          <li v-for="def in events" :key="def.name">
            <button
              type="button"
              class="event-config-item"
              :class="{ active: activeEvent === def.name }"
              :data-testid="`event-config-item-${def.name}`"
              @click="activeEvent = def.name"
            >
              <span class="event-config-item-label">{{ def.label }}</span>
              <code class="event-config-item-fn">{{ def.name }}</code>
            </button>
          </li>
        </ul>
        <div class="event-config-editor-pane">
          <div class="event-config-editor-head">
            <span class="event-config-editor-title">{{ activeDefinition.label }}</span>
            <el-button size="small" link data-testid="event-config-template" @click="insertTemplate">
              插入模板
            </el-button>
          </div>
          <el-input
            v-model="draft[activeEvent]"
            type="textarea"
            :rows="14"
            resize="vertical"
            spellcheck="false"
            class="event-config-editor"
            :placeholder="`function ${activeDefinition.functionName}($inject) { ... }`"
            data-testid="event-config-editor"
          />
        </div>
      </div>
      <p v-if="error" class="event-config-error" data-testid="event-config-error">{{ error }}</p>
    </div>
    <template #footer>
      <el-button data-testid="event-config-cancel" @click="handleCancel">取消</el-button>
      <el-button type="primary" data-testid="event-config-save" @click="handleSave">保存</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.event-config {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.event-config-hint {
  margin: 0;
  padding: 8px 10px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius);
  background: var(--lc-surface-raised);
  font-size: 12px;
  line-height: 1.65;
  color: var(--lc-text-2);
}

.event-config-hint code {
  padding: 1px 5px;
  border-radius: var(--lc-radius-sm);
  background: var(--lc-surface-sunken);
  color: var(--lc-signal-text);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.event-config-body {
  display: flex;
  gap: 14px;
  min-height: 300px;
}

.event-config-list {
  flex: none;
  width: 172px;
  margin: 0;
  padding: 6px;
  list-style: none;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-lg);
  background: var(--lc-surface-sunken);
}

.event-config-item {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  justify-content: center;
  gap: 3px;
  width: 100%;
  padding: 8px 10px;
  border: 1px solid transparent;
  border-left: 3px solid transparent;
  border-radius: var(--lc-radius-sm);
  background: transparent;
  color: var(--lc-text-2);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.15s ease;
}

.event-config-item:hover {
  background: var(--lc-surface-raised);
  color: var(--lc-text);
}

.event-config-item.active {
  border-color: var(--lc-border);
  border-left-color: var(--lc-signal);
  background: var(--lc-signal-soft-solid);
  color: var(--lc-text);
}

.event-config-item-label {
  font-weight: 500;
}

.event-config-item.active .event-config-item-label {
  font-weight: 600;
}

.event-config-item-fn {
  font-size: 11px;
  color: var(--lc-text-3);
}

.event-config-item.active .event-config-item-fn {
  color: var(--lc-signal-text);
}

.event-config-editor-pane {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.event-config-editor-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 24px;
}

.event-config-editor-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--lc-text);
}

.event-config-editor :deep(textarea) {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12.5px;
  line-height: 1.65;
  background: var(--lc-surface-sunken);
}

.event-config-dialog :deep(.el-dialog__footer) {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
}

.event-config-dialog :deep(.el-dialog__footer .el-button + .el-button) {
  margin-left: 0;
}

.event-config-error {
  margin: 0;
  font-size: 12px;
  color: var(--lc-danger);
}
</style>
