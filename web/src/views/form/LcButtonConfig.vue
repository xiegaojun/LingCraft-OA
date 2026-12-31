<script setup lang="ts">
import { computed, inject, ref } from 'vue';
import { BUTTON_EVENT_CONFIGS, EventConfigDialog, fnXToEventScript, eventScriptToFnX } from '@/components/event-config';
import { FORM_BUTTON_POSITION_OPTIONS, FORM_BUTTON_STYLE_OPTIONS } from './form-buttons';

/**
 * 按钮业务组件（lcButton）配置面板（#62）：
 * - 标准动作（save/saveDraft/submit/reset，内置语义，不依赖按钮目录）或内联自定义按钮（按钮键 + 名称/图标/样式/位置）；
 * - 内联自定义按钮点击事件复用共享事件配置弹窗（仅 click，function onClick($inject){...}，$inject={api,ctx}），
 *   保存为 rule on.click 的 `$FNX:` 函数脚本体；权限码按所属菜单按钮键授权 `menu:<menuId>:custom:<key>`；
 * - 旧按钮目录引用（buttonId）只读兼容，切换为标准动作或内联自定义后自动移除。
 */
interface ActiveRule {
  type?: string;
  props?: Record<string, unknown>;
  on?: Record<string, string>;
  /** 设计器内部事件键（loadRule 将 on 映射为 _on，getRule 时还原为 on） */
  _on?: Record<string, string>;
}

interface DesignerVm {
  setupState?: {
    activeRule?: ActiveRule | null;
  };
}

const ACTION_OPTIONS = [
  { value: '', label: '内联自定义按钮' },
  { value: 'save', label: '标准动作：保存' },
  { value: 'saveDraft', label: '标准动作：保存草稿' },
  { value: 'submit', label: '标准动作：提交审批' },
  { value: 'reset', label: '标准动作：重置' },
];

const designer = inject<DesignerVm>('designer', {});
const rule = computed<ActiveRule | null>(() => designer?.setupState?.activeRule ?? null);
const visible = computed(() => rule.value?.type === 'lcButton');
const props = computed<Record<string, unknown>>(() => rule.value?.props ?? {});
const eventDialogVisible = ref(false);

function ensureProps(): Record<string, unknown> {
  if (!rule.value) return {};
  if (!rule.value.props) rule.value.props = {};
  return rule.value.props;
}

const action = computed<string>({
  get: () => (typeof props.value.action === 'string' ? props.value.action : ''),
  set: (value: string) => {
    const p = ensureProps();
    delete p.buttonId;
    if (value) {
      delete p.key;
      p.action = value;
      if (typeof p.label !== 'string' || p.label.trim() === '') {
        p.label = '按钮';
      }
    } else {
      delete p.action;
      if (typeof p.key !== 'string' || p.key.trim() === '') {
        p.key = `btn_${Date.now().toString(36)}`;
      }
      if (typeof p.label !== 'string' || p.label.trim() === '') {
        p.label = '自定义按钮';
      }
    }
  },
});

const isCustomMode = computed(() => action.value === '');

const key = computed<string>({
  get: () => (typeof props.value.key === 'string' ? props.value.key : ''),
  set: (value: string) => {
    const p = ensureProps();
    p.key = value.trim();
    delete p.buttonId;
    delete p.action;
  },
});

const label = computed<string>({
  get: () => (typeof props.value.label === 'string' ? props.value.label : ''),
  set: (value: string) => {
    ensureProps().label = value;
  },
});

const icon = computed<string>({
  get: () => (typeof props.value.icon === 'string' ? props.value.icon : ''),
  set: (value: string) => {
    ensureProps().icon = value.trim();
  },
});

const buttonStyle = computed<string>({
  get: () => (typeof props.value.buttonStyle === 'string' ? props.value.buttonStyle : 'default'),
  set: (value: string) => {
    ensureProps().buttonStyle = value || 'default';
  },
});

const position = computed<string>({
  get: () => (typeof props.value.position === 'string' ? props.value.position : 'formInline'),
  set: (value: string) => {
    ensureProps().position = value || 'formInline';
  },
});

const eventDialogValue = computed<Record<string, string>>(() => {
  const click = rule.value?._on?.click ?? rule.value?.on?.click;
  const value: Record<string, string> = {};
  if (typeof click === 'string' && click.trim() !== '') {
    value.click = fnXToEventScript(click, 'onClick');
  }
  return value;
});

function handleEventSave(events: Record<string, string>): void {
  if (!rule.value) return;
  const current = rule.value._on ?? rule.value.on ?? {};
  const click = events.click?.trim() ?? '';
  delete rule.value.on;
  if (click === '') {
    const next = { ...current };
    delete next.click;
    if (Object.keys(next).length === 0) delete rule.value._on;
    else rule.value._on = next;
    return;
  }
  rule.value._on = { ...current, click: eventScriptToFnX(click, 'onClick') };
}
</script>

<template>
  <div v-if="visible" class="lc-button-config" data-testid="lc-button-config">
    <div class="lc-button-config-title">按钮配置</div>
    <div class="lc-button-config-row">
      <span class="lc-button-config-label">动作类型</span>
      <el-select v-model="action" size="small" class="lc-button-config-control" data-testid="lc-button-action">
        <el-option v-for="option in ACTION_OPTIONS" :key="option.value" :label="option.label" :value="option.value" />
      </el-select>
    </div>
    <p v-if="isCustomMode" class="lc-button-config-hint">
      内联自定义按钮随表单保存，不进入按钮目录；权限码按所属菜单按钮键授权（<code
        >menu:&lt;menuId&gt;:custom:{{ key || '按钮键' }}</code
      >）。
    </p>
    <template v-if="isCustomMode">
      <div class="lc-button-config-row">
        <span class="lc-button-config-label">按钮键</span>
        <el-input
          v-model="key"
          size="small"
          class="lc-button-config-control"
          placeholder="字母开头，仅含字母/数字/下划线/连字符"
          data-testid="lc-button-key"
        />
      </div>
    </template>
    <div class="lc-button-config-row">
      <span class="lc-button-config-label">按钮名称</span>
      <el-input v-model="label" size="small" class="lc-button-config-control" data-testid="lc-button-label" />
    </div>
    <div class="lc-button-config-row">
      <span class="lc-button-config-label">按钮图标</span>
      <el-input
        v-model="icon"
        size="small"
        class="lc-button-config-control"
        placeholder="Element 图标名"
        data-testid="lc-button-icon"
      />
    </div>
    <div class="lc-button-config-row">
      <span class="lc-button-config-label">按钮样式</span>
      <el-select v-model="buttonStyle" size="small" class="lc-button-config-control" data-testid="lc-button-style">
        <el-option
          v-for="option in FORM_BUTTON_STYLE_OPTIONS"
          :key="option.value"
          :label="option.label"
          :value="option.value"
        />
      </el-select>
    </div>
    <div class="lc-button-config-row">
      <span class="lc-button-config-label">按钮位置</span>
      <el-select v-model="position" size="small" class="lc-button-config-control" data-testid="lc-button-position">
        <el-option
          v-for="option in FORM_BUTTON_POSITION_OPTIONS"
          :key="option.value"
          :label="option.label"
          :value="option.value"
        />
      </el-select>
    </div>
    <div v-if="isCustomMode" class="lc-button-config-row">
      <span class="lc-button-config-label">点击事件</span>
      <el-button size="small" data-testid="lc-button-event-config" @click="eventDialogVisible = true">
        {{ eventDialogValue.click ? '编辑事件脚本' : '配置事件脚本' }}
      </el-button>
    </div>
    <p class="lc-button-config-hint">脚本在用户浏览器执行，保存时仅做语法校验；$inject 注入 { api, ctx }。</p>
    <EventConfigDialog
      v-model="eventDialogVisible"
      :title="`按钮「${label || '自定义按钮'}」事件配置`"
      :events="[...BUTTON_EVENT_CONFIGS]"
      :value="eventDialogValue"
      @save="handleEventSave"
    />
  </div>
</template>

<style scoped>
.lc-button-config {
  margin-top: 12px;
  padding-top: 8px;
  border-top: 1px solid var(--lc-border);
}

.lc-button-config-title {
  margin-bottom: 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--lc-text);
}

.lc-button-config-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}

.lc-button-config-label {
  flex: none;
  font-size: 12px;
  color: var(--lc-text-2);
}

.lc-button-config-control {
  width: 180px;
  flex: none;
}

.lc-button-config-hint {
  margin: 0 0 8px;
  font-size: 11px;
  line-height: 1.5;
  color: var(--lc-text-muted);
}

.lc-button-config-hint code {
  padding: 1px 4px;
  border-radius: 4px;
  background: var(--lc-surface-sunken);
  color: var(--lc-text);
}
</style>
