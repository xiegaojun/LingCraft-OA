<script setup lang="ts">
import { computed, inject } from 'vue';
import type { ButtonItem, FlowBindingItem, FormButtonConfig, FormFieldType } from '@/types/api';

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
  formEventSubmit: string;
  formEventReset: string;
  isEdit: boolean;
  hasForm: boolean;
  formId: number | null;
  evolutionRows: EvolutionRow[];
  typeOptions: Array<{ value: FormFieldType; label: string }>;
  buttonCatalog: ButtonItem[];
  buttonConfigs: FormButtonConfig[];
  buttonToAdd: number | null;
  bindingFlows: FlowBindingItem[];
  bindingError: string;
  bindingSaving: boolean;
  addButtonConfig: (buttonId: number | null) => void;
  removeButtonConfig: (index: number) => void;
  moveButtonConfig: (index: number, delta: number) => void;
  toggleFlowBinding: (flow: FlowBindingItem, checked: boolean) => void;
  openCreateFlow: () => void;
}

const ctx = inject<FormConfigContext>('lcFormConfig')!;

const availableButtons = computed<ButtonItem[]>(() => {
  const used = new Set(ctx.buttonConfigs.map((config) => config.buttonId));
  return ctx.buttonCatalog.filter((button) => !used.has(button.id));
});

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
        脚本在用户浏览器中执行，保存时仅做语法校验。onSubmit 在保存成功后执行，onReset 在重置后执行，可使用 api 与 ctx。
      </p>
      <el-input
        v-model="ctx.formEventSubmit"
        type="textarea"
        :rows="2"
        placeholder="onSubmit 事件脚本"
        data-testid="settings-event-submit"
      />
      <el-input
        v-model="ctx.formEventReset"
        type="textarea"
        :rows="2"
        class="lc-form-config-gap"
        placeholder="onReset 事件脚本"
        data-testid="settings-event-reset"
      />
    </div>

    <div class="lc-form-config-section" data-testid="settings-buttons">
      <div class="lc-form-config-subtitle">按钮配置</div>
      <p class="lc-form-config-hint">
        从按钮目录选择按钮，可本地改名/图标/显隐/排序；默认带入提交/保存/保存草稿。标准按钮走内置语义，自定义按钮执行其
        JS 脚本。
      </p>
      <p v-if="ctx.buttonConfigs.length === 0" class="lc-form-config-hint" data-testid="settings-buttons-empty">
        未配置按钮，运行时使用默认按钮行为。
      </p>
      <div
        v-for="(config, index) in ctx.buttonConfigs"
        :key="config.buttonId"
        class="lc-form-config-button"
        :data-testid="`settings-button-row-${config.buttonId}`"
      >
        <div class="lc-form-config-button-head">
          <span class="lc-form-config-button-name">{{ buttonConfigLabelOf(config) }}</span>
          <div>
            <el-button
              size="small"
              link
              :disabled="index === 0"
              :data-testid="`settings-button-up-${config.buttonId}`"
              @click="ctx.moveButtonConfig(index, -1)"
            >
              上移
            </el-button>
            <el-button
              size="small"
              link
              :disabled="index === ctx.buttonConfigs.length - 1"
              :data-testid="`settings-button-down-${config.buttonId}`"
              @click="ctx.moveButtonConfig(index, 1)"
            >
              下移
            </el-button>
            <el-button
              size="small"
              link
              type="danger"
              :data-testid="`settings-button-remove-${config.buttonId}`"
              @click="ctx.removeButtonConfig(index)"
            >
              移除
            </el-button>
          </div>
        </div>
        <div class="lc-form-config-button-fields">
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
      </div>
      <el-select
        v-model="ctx.buttonToAdd"
        size="small"
        class="lc-form-config-add"
        placeholder="从按钮目录添加按钮"
        data-testid="settings-button-add"
        @change="ctx.addButtonConfig"
      >
        <el-option
          v-for="button in availableButtons"
          :key="button.id"
          :label="`${button.name}（${button.code}）`"
          :value="button.id"
        />
      </el-select>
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
  color: var(--lc-text-muted);
}

.lc-form-config-evolution-type {
  width: 100%;
}
</style>
