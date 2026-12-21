<script setup lang="ts">
import { computed, inject, ref } from 'vue';
import type { ButtonItem, FlowBindingItem, FormButtonConfig, FormFieldType } from '@/types/api';
import { BUTTON_EVENT_CONFIGS, EventConfigDialog, type EventConfigDefinition } from '@/components/event-config';
import { FORM_BUTTON_POSITION_OPTIONS, FORM_BUTTON_STYLE_OPTIONS } from './form-buttons';

interface EvolutionRow {
  name: string;
  label: string;
  originalType: FormFieldType;
  type: FormFieldType;
  hidden: boolean;
}

interface FormConfigContext {
  draftEnabled: boolean;
  mergeSaveSubmit: boolean;
  submitButtonVisible: boolean;
  submitButtonText: string;
  resetButtonVisible: boolean;
  resetButtonText: string;
  formEvents: { onSubmit: string; onReset: string };
  isEdit: boolean;
  hasForm: boolean;
  formId: number | null;
  evolutionRows: EvolutionRow[];
  typeOptions: Array<{ value: FormFieldType; label: string }>;
  buttonCatalog: ButtonItem[];
  buttonConfigs: FormButtonConfig[];
  addCustomButton: () => void;
  removeButtonConfig: (index: number) => void;
  moveButtonConfig: (index: number, delta: number) => void;
  bindingFlows: FlowBindingItem[];
  bindingError: string;
  bindingSaving: boolean;
  toggleFlowBinding: (flow: FlowBindingItem, checked: boolean) => Promise<void>;
  openCreateFlow: () => void;
}

const ctx = inject<FormConfigContext>('lcFormConfig')!;

const formEventDefinitions: EventConfigDefinition[] = [
  { name: 'onSubmit', label: '提交后事件（onSubmit）', functionName: 'onSubmit' },
  { name: 'onReset', label: '重置后事件（onReset）', functionName: 'onReset' },
];
const buttonEventDefinitions: EventConfigDefinition[] = [...BUTTON_EVENT_CONFIGS];

const eventDialogVisible = ref(false);
const eventDialogMode = ref<'form' | 'button' | null>(null);
const eventDialogButtonIndex = ref<number | null>(null);

const eventDialogEvents = computed<EventConfigDefinition[]>(() =>
  eventDialogMode.value === 'form' ? formEventDefinitions : buttonEventDefinitions,
);

const eventDialogTitle = computed<string>(() => {
  if (eventDialogMode.value === 'form') {
    return '表单事件配置';
  }
  const index = eventDialogButtonIndex.value;
  const config = index === null ? undefined : ctx.buttonConfigs[index];
  return `按钮「${config?.label || '自定义按钮'}」事件配置`;
});

const eventDialogValue = computed<Record<string, string>>(() => {
  if (eventDialogMode.value === 'form') {
    return { onSubmit: ctx.formEvents.onSubmit, onReset: ctx.formEvents.onReset };
  }
  const index = eventDialogButtonIndex.value;
  const config = index === null ? undefined : ctx.buttonConfigs[index];
  return { ...(config?.events ?? {}) };
});

function openFormEvents(): void {
  eventDialogMode.value = 'form';
  eventDialogButtonIndex.value = null;
  eventDialogVisible.value = true;
}

function openButtonEvents(index: number): void {
  eventDialogMode.value = 'button';
  eventDialogButtonIndex.value = index;
  eventDialogVisible.value = true;
}

function handleEventSave(events: Record<string, string>): void {
  if (eventDialogMode.value === 'form') {
    ctx.formEvents.onSubmit = events.onSubmit ?? '';
    ctx.formEvents.onReset = events.onReset ?? '';
    return;
  }
  const index = eventDialogButtonIndex.value;
  const config = index === null ? undefined : ctx.buttonConfigs[index];
  if (config && config.key) {
    config.events = { ...events };
  }
}

function buttonDefinitionOf(buttonId: number): ButtonItem | undefined {
  return ctx.buttonCatalog.find((button) => button.id === buttonId);
}

function buttonConfigLabelOf(config: FormButtonConfig): string {
  return config.label || buttonDefinitionOf(config.buttonId)?.name || `按钮 #${config.buttonId}`;
}
</script>

<template>
  <div class="lc-form-config" data-testid="lc-form-config">
    <div class="lc-form-config-section" data-testid="settings-switches">
      <div class="lc-form-config-subtitle">草稿与提交</div>
      <div class="lc-form-config-row">
        <div class="lc-form-config-label">
          <span>启用草稿</span>
          <small>运行时显示「保存草稿」按钮：跳过必填校验，保存未提交审批的草稿记录</small>
        </div>
        <el-switch v-model="ctx.draftEnabled" data-testid="settings-draft-enabled" />
      </div>
      <div class="lc-form-config-row">
        <div class="lc-form-config-label">
          <span>合并保存与提交</span>
          <small>运行时不显示单独「保存」按钮，只显示「提交」按钮（一步保存并发起审批）</small>
        </div>
        <el-switch v-model="ctx.mergeSaveSubmit" data-testid="settings-merge-save-submit" />
      </div>
    </div>

    <div class="lc-form-config-section" data-testid="settings-form-events">
      <div class="lc-form-config-subtitle">表单按钮与事件</div>
      <div class="lc-form-config-row">
        <div class="lc-form-config-label">
          <span>显示提交按钮</span>
          <small>关闭后运行时不显示提交按钮</small>
        </div>
        <el-switch v-model="ctx.submitButtonVisible" data-testid="settings-submit-visible" />
      </div>
      <div class="lc-form-config-row">
        <div class="lc-form-config-label"><span>提交按钮文案</span><small>留空用默认文案</small></div>
        <el-input
          v-model="ctx.submitButtonText"
          size="small"
          class="lc-form-config-field"
          placeholder="提交"
          data-testid="settings-submit-text"
        />
      </div>
      <div class="lc-form-config-row">
        <div class="lc-form-config-label">
          <span>显示重置按钮</span>
          <small>关闭后运行时不显示重置按钮</small>
        </div>
        <el-switch v-model="ctx.resetButtonVisible" data-testid="settings-reset-visible" />
      </div>
      <div class="lc-form-config-row">
        <div class="lc-form-config-label"><span>重置按钮文案</span><small>留空用「重置」</small></div>
        <el-input
          v-model="ctx.resetButtonText"
          size="small"
          class="lc-form-config-field"
          placeholder="重置"
          data-testid="settings-reset-text"
        />
      </div>
      <p class="lc-form-config-hint">
        脚本在用户浏览器中执行，保存时仅做语法校验。onSubmit 在保存成功后执行，onReset
        在重置后执行；点击右侧按钮在共享事件配置弹窗中编辑
        <code>function onSubmit($inject){...}</code> / <code>function onReset($inject){...}</code>。
      </p>
      <div class="lc-form-config-row">
        <div class="lc-form-config-label">
          <span>提交后事件（onSubmit）</span>
          <small>{{ ctx.formEvents.onSubmit ? '已配置事件脚本（点击编辑）' : '未配置：点击配置事件脚本' }}</small>
        </div>
        <el-button size="small" data-testid="settings-event-submit-btn" @click="openFormEvents">
          {{ ctx.formEvents.onSubmit ? '编辑事件脚本' : '配置事件脚本' }}
        </el-button>
      </div>
      <div class="lc-form-config-row">
        <div class="lc-form-config-label">
          <span>重置后事件（onReset）</span>
          <small>{{ ctx.formEvents.onReset ? '已配置事件脚本（点击编辑）' : '未配置：点击配置事件脚本' }}</small>
        </div>
        <el-button size="small" data-testid="settings-event-reset-btn" @click="openFormEvents">
          {{ ctx.formEvents.onReset ? '编辑事件脚本' : '配置事件脚本' }}
        </el-button>
      </div>
    </div>

    <div class="lc-form-config-section" data-testid="settings-buttons">
      <div class="lc-form-config-subtitle">按钮配置</div>
      <p class="lc-form-config-hint">
        标准按钮为内置固定动作（提交/保存/保存草稿），不可增删，可本地改名/图标/显隐/排序；表单自定义按钮随表单保存（内联），权限码按所属菜单按钮键授权
        <code>menu:&lt;menuId&gt;:custom:&lt;按钮键&gt;</code>，点击事件复用共享事件配置弹窗。
      </p>
      <p v-if="ctx.buttonConfigs.length === 0" class="lc-form-config-hint" data-testid="settings-buttons-empty">
        未配置按钮，运行时使用默认按钮行为。
      </p>
      <div
        v-for="(config, index) in ctx.buttonConfigs"
        :key="config.key ? `custom-${config.key}` : `standard-${config.buttonId}`"
        class="lc-form-config-button"
        :data-testid="
          config.key ? `settings-custom-button-row-${config.key}` : `settings-button-row-${config.buttonId}`
        "
      >
        <div class="lc-form-config-button-head">
          <span class="lc-form-config-button-name">
            {{ config.key ? config.label || '自定义按钮' : buttonConfigLabelOf(config) }}
            <code v-if="config.key" class="lc-form-config-name">custom:{{ config.key }}</code>
          </span>
          <div>
            <el-button
              size="small"
              link
              :disabled="index === 0"
              :data-testid="
                config.key ? `settings-custom-button-up-${config.key}` : `settings-button-up-${config.buttonId}`
              "
              @click="ctx.moveButtonConfig(index, -1)"
            >
              上移
            </el-button>
            <el-button
              size="small"
              link
              :disabled="index === ctx.buttonConfigs.length - 1"
              :data-testid="
                config.key ? `settings-custom-button-down-${config.key}` : `settings-button-down-${config.buttonId}`
              "
              @click="ctx.moveButtonConfig(index, 1)"
            >
              下移
            </el-button>
            <el-button
              v-if="config.key"
              size="small"
              link
              type="danger"
              :data-testid="`settings-custom-button-remove-${config.key}`"
              @click="ctx.removeButtonConfig(index)"
            >
              移除
            </el-button>
          </div>
        </div>
        <div v-if="!config.key" class="lc-form-config-button-fields">
          <el-input
            v-model="config.label"
            size="small"
            placeholder="本地名称（留空用按钮目录名称）"
            :data-testid="`settings-button-label-${config.buttonId}`"
          />
          <el-input
            v-model="config.icon"
            size="small"
            placeholder="本地图标（Element 图标名）"
            :data-testid="`settings-button-icon-${config.buttonId}`"
          />
          <el-switch
            v-model="config.visible"
            size="small"
            active-text="显示"
            :data-testid="`settings-button-visible-${config.buttonId}`"
          />
        </div>
        <div v-else class="lc-form-config-button-fields lc-form-config-button-fields--custom">
          <el-input
            v-model="config.label"
            size="small"
            placeholder="按钮名称（必填）"
            :data-testid="`settings-custom-button-label-${config.key}`"
          />
          <el-input
            v-model="config.icon"
            size="small"
            placeholder="图标（Element 图标名）"
            :data-testid="`settings-custom-button-icon-${config.key}`"
          />
          <el-select
            v-model="config.buttonStyle"
            size="small"
            placeholder="样式"
            :data-testid="`settings-custom-button-style-${config.key}`"
          >
            <el-option
              v-for="option in FORM_BUTTON_STYLE_OPTIONS"
              :key="option.value"
              :label="option.label"
              :value="option.value"
            />
          </el-select>
          <el-select
            v-model="config.position"
            size="small"
            placeholder="位置"
            :data-testid="`settings-custom-button-position-${config.key}`"
          >
            <el-option
              v-for="option in FORM_BUTTON_POSITION_OPTIONS"
              :key="option.value"
              :label="option.label"
              :value="option.value"
            />
          </el-select>
          <el-switch
            v-model="config.visible"
            size="small"
            active-text="显示"
            :data-testid="`settings-custom-button-visible-${config.key}`"
          />
          <el-button
            size="small"
            :data-testid="`settings-custom-button-event-${config.key}`"
            @click="openButtonEvents(index)"
          >
            {{ config.events?.click ? '编辑事件脚本' : '配置事件脚本' }}
          </el-button>
        </div>
      </div>
      <el-button size="small" data-testid="settings-custom-button-add" @click="ctx.addCustomButton">
        添加自定义按钮
      </el-button>
    </div>

    <div class="lc-form-config-section" data-testid="settings-flows">
      <div class="lc-form-config-subtitle">绑定流程</div>
      <p class="lc-form-config-hint">
        展示并绑定本表单的流程：勾选已有流程（流程归属唯一表单，勾选其它表单的流程会改绑到本表单），取消勾选即解绑；也可新建流程并自动带入本表单。
      </p>
      <p v-if="!ctx.hasForm" class="lc-form-config-hint" data-testid="settings-flows-disabled">
        保存表单后可绑定流程与新建流程。
      </p>
      <template v-else>
        <p v-if="ctx.bindingError" class="lc-form-config-error" data-testid="settings-flows-error">
          {{ ctx.bindingError }}
        </p>
        <p v-if="ctx.bindingFlows.length === 0" class="lc-form-config-hint" data-testid="settings-flows-empty">
          暂无已有流程，可点击「新建流程」创建并绑定。
        </p>
        <div
          v-for="flow in ctx.bindingFlows"
          :key="flow.id"
          class="lc-form-config-flow"
          :data-testid="`settings-flow-option-${flow.id}`"
        >
          <el-checkbox
            :model-value="flow.formId === ctx.formId"
            :disabled="ctx.bindingSaving"
            @change="ctx.toggleFlowBinding(flow, Boolean($event))"
          >
            {{ flow.name }}
            <span v-if="flow.formId !== null && flow.formId !== ctx.formId" class="lc-form-config-name">
              （当前归属：{{ flow.formName || `#${flow.formId}` }}）
            </span>
          </el-checkbox>
        </div>
        <el-button size="small" data-testid="settings-create-flow" @click="ctx.openCreateFlow">新建流程</el-button>
      </template>
    </div>

    <div v-if="ctx.isEdit" class="lc-form-config-section" data-testid="designer-evolution">
      <div class="lc-form-config-subtitle">字段演进</div>
      <p class="lc-form-config-hint">
        已保存字段可修改类型或隐藏/停用；不删除列与历史数据，新增字段请直接拖入左侧组件。
      </p>
      <div
        v-for="row in ctx.evolutionRows"
        :key="row.name"
        class="lc-form-config-evolution"
        :data-testid="`evolution-row-${row.name}`"
      >
        <div class="lc-form-config-evolution-head">
          <span class="lc-form-config-label">{{ row.label }}</span>
          <code class="lc-form-config-name">{{ row.name }}</code>
        </div>
        <el-select
          v-model="row.type"
          size="small"
          class="lc-form-config-evolution-type"
          :data-testid="`evolution-type-${row.name}`"
        >
          <el-option
            v-for="option in ctx.typeOptions"
            :key="option.value"
            :label="option.label"
            :value="option.value"
          />
        </el-select>
        <el-switch
          v-model="row.hidden"
          size="small"
          active-text="隐藏/停用"
          :data-testid="`evolution-hidden-${row.name}`"
        />
      </div>
    </div>

    <EventConfigDialog
      v-model="eventDialogVisible"
      :title="eventDialogTitle"
      :events="eventDialogEvents"
      :value="eventDialogValue"
      @save="handleEventSave"
    />
  </div>
</template>

<style scoped>
.lc-form-config {
  padding: 4px 2px 16px;
}

.lc-form-config-section {
  margin-bottom: 16px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--lc-border);
}

.lc-form-config-subtitle {
  margin-bottom: 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--lc-text);
}

.lc-form-config-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}

.lc-form-config-label {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12px;
  color: var(--lc-text);
}

.lc-form-config-label small,
.lc-form-config-hint {
  margin: 0 0 6px;
  font-size: 11px;
  line-height: 1.5;
  color: var(--lc-text-muted);
}

.lc-form-config-label small {
  margin: 0;
}

.lc-form-config-hint code {
  padding: 1px 4px;
  border-radius: 4px;
  background: var(--lc-surface-sunken);
  color: var(--lc-text);
}

.lc-form-config-field {
  width: 140px;
  flex: none;
}

.lc-form-config-gap {
  margin-top: 8px;
}

.lc-form-config-error {
  margin: 0 0 6px;
  font-size: 12px;
  color: var(--lc-danger);
}

.lc-form-config-button {
  margin-bottom: 8px;
  padding: 8px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-lg);
  background: var(--lc-surface);
}

.lc-form-config-button-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 6px;
}

.lc-form-config-button-name {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--lc-text);
}

.lc-form-config-button-fields {
  display: grid;
  grid-template-columns: 1fr 1fr auto;
  gap: 6px;
  align-items: center;
}

.lc-form-config-button-fields--custom {
  grid-template-columns: 1fr 1fr;
}

.lc-form-config-add {
  width: 100%;
}

.lc-form-config-flow {
  margin-bottom: 4px;
}

.lc-form-config-evolution {
  display: grid;
  grid-template-columns: 1fr;
  gap: 4px;
  margin-bottom: 10px;
  padding: 8px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-lg);
  background: var(--lc-surface);
}

.lc-form-config-evolution-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.lc-form-config-name {
  font-size: 11px;
  font-weight: 400;
  color: var(--lc-text-muted);
}

.lc-form-config-evolution-type {
  width: 100%;
}
</style>
