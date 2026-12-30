<script setup lang="ts">
import { computed, inject, ref, type Ref } from 'vue';
import { collectFormulaFieldsFromRules, type FormulaFieldInput } from '@/utils/formula';
import { analyzeFormulaExpression } from './formula-dialog';
import LcFormulaDialog from './LcFormulaDialog.vue';
import { PICKER_CARRY_SOURCE_OPTIONS } from './form-schema';

/**
 * 组件页签「LingCraft 扩展」面板：挂在官方右侧属性面板末尾，直接编辑当前激活规则的服务端契约扩展键：
 * - props.lcHidden：隐藏字段（唯一隐藏入口；运行时不渲染/不校验/不入参，不删除列与历史数据）
 * - props.lcComputed：计算公式（右栏显示公式摘要 + 「配置公式」按钮打开可视化弹窗；摘要下方即时显示校验状态）
 * - props.carryOver：弹窗选择器的带出字段映射（源字段 → 目标字段）
 */
interface ActiveRule {
  type?: string;
  field?: string;
  title?: unknown;
  props?: Record<string, unknown>;
}

interface DesignerVm {
  setupState?: {
    activeRule?: ActiveRule | null;
    getRule?: () => unknown;
  };
}

interface FormulaStatus {
  level: 'valid' | 'error' | 'warning';
  message: string;
}

interface CarryRow {
  source: string;
  target: string;
}

const designer = inject<DesignerVm>('designer', {});
const rule = computed<ActiveRule | null>(() => designer?.setupState?.activeRule ?? null);
const isField = computed(() => typeof rule.value?.field === 'string' && rule.value?.field !== '');
const pickerType = computed<'userPicker' | 'deptPicker' | 'rolePicker' | ''>(() => {
  const type = rule.value?.type;
  if (type === 'lcUserPicker') return 'userPicker';
  if (type === 'lcDeptPicker') return 'deptPicker';
  if (type === 'lcRolePicker') return 'rolePicker';
  return '';
});

function ensureProps(): Record<string, unknown> {
  if (!rule.value) {
    return {};
  }
  if (!rule.value.props) {
    rule.value.props = {};
  }
  return rule.value.props;
}

const lcHidden = computed<boolean>({
  get: () => rule.value?.props?.lcHidden === true,
  set: (value: boolean) => {
    const props = ensureProps();
    if (value) props.lcHidden = true;
    else delete props.lcHidden;
  },
});

const lcComputed = computed<string>({
  get: () => (typeof rule.value?.props?.lcComputed === 'string' ? rule.value.props.lcComputed : ''),
  set: (value: string) => {
    const props = ensureProps();
    if (value.trim() !== '') props.lcComputed = value.trim();
    else delete props.lcComputed;
  },
});

/** 既有已保存定义中的公式基线（由 FormDesigner 提供）：用于区分「未修改的旧公式」与新增/修改的公式 */
const formulaBaseline = inject<Ref<Record<string, string>> | undefined>('lcFormulaBaseline', undefined);

const activeFieldName = computed(() => (typeof rule.value?.field === 'string' ? rule.value.field.trim() : ''));
const savedExpression = computed(() => lcComputed.value.trim());
const formulaDialogVisible = ref(false);

/** 设计器当前主表单字段（含公式与组件类型）：供公式弹窗的字段列表、跨字段校验与试算使用 */
const formulaFields = computed<FormulaFieldInput[]>(() => {
  let rules: unknown;
  try {
    rules = designer?.setupState?.getRule?.() ?? [];
  } catch {
    rules = [];
  }
  return collectFormulaFieldsFromRules(rules);
});

function activeFieldTitle(): string {
  const raw = rule.value?.title;
  if (typeof raw === 'string' && raw.trim() !== '') return raw.trim();
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const record = raw as Record<string, unknown>;
    if (typeof record['zh-cn'] === 'string' && record['zh-cn'].trim() !== '') return record['zh-cn'].trim();
    for (const value of Object.values(record)) {
      if (typeof value === 'string' && value.trim() !== '') return value.trim();
    }
  }
  return '';
}

const activeFieldLabel = computed(() => activeFieldTitle() || activeFieldName.value);
const activeBaselineFormula = computed(() => {
  const baseline = formulaBaseline?.value ?? {};
  const stored = baseline[activeFieldName.value];
  return typeof stored === 'string' ? stored : '';
});

/** 计算公式实时校验状态：✓ 公式有效 / 具体错误（语法/未知字段/自引用/循环引用）/ 未修改旧公式警告 */
const formulaStatus = computed<FormulaStatus | null>(() => {
  const expression = savedExpression.value;
  const fieldName = activeFieldName.value;
  if (expression === '' || fieldName === '') {
    return null;
  }
  const result = analyzeFormulaExpression(expression, formulaFields.value, fieldName, activeBaselineFormula.value);
  if (result.blocking.length === 0 && result.warnings.length === 0) {
    return { level: 'valid', message: '✓ 公式有效' };
  }
  if (result.blocking.length > 0) {
    return { level: 'error', message: result.blocking[0].message };
  }
  return { level: 'warning', message: `旧公式未修改，存在警告：${result.warnings[0].message}` };
});

function openFormulaDialog(): void {
  if (!rule.value || activeFieldName.value === '') return;
  formulaDialogVisible.value = true;
}

function applyFormula(expression: string): void {
  lcComputed.value = expression;
}

const carryRows = computed<CarryRow[]>(() => {
  const raw = rule.value?.props?.carryOver;
  if (!Array.isArray(raw)) return [];
  return raw as CarryRow[];
});

const sourceOptions = computed(() => (pickerType.value ? PICKER_CARRY_SOURCE_OPTIONS[pickerType.value] : []));

function updateCarryRows(rows: CarryRow[]): void {
  const props = ensureProps();
  if (rows.length > 0) props.carryOver = rows.map((row) => ({ source: row.source, target: row.target }));
  else delete props.carryOver;
}

function addCarryRow(): void {
  const rows = carryRows.value.map((row) => ({ ...row }));
  const first = sourceOptions.value[0]?.value ?? '';
  rows.push({ source: first, target: '' });
  updateCarryRows(rows);
}

function removeCarryRow(index: number): void {
  const rows = carryRows.value.map((row) => ({ ...row }));
  rows.splice(index, 1);
  updateCarryRows(rows);
}

function updateCarryRow(index: number, patch: Partial<CarryRow>): void {
  const rows = carryRows.value.map((row) => ({ ...row }));
  if (!rows[index]) return;
  rows[index] = { ...rows[index], ...patch };
  updateCarryRows(rows);
}
</script>

<template>
  <div v-if="rule && isField" class="lc-component-ext" data-testid="lc-component-ext">
    <div class="lc-component-ext-title">LingCraft 扩展</div>
    <div class="lc-component-ext-row">
      <span class="lc-component-ext-label">隐藏字段</span>
      <el-switch v-model="lcHidden" size="small" data-testid="lc-ext-hidden" />
    </div>
    <div class="lc-computed-block">
      <div class="lc-computed-head">
        <span class="lc-component-ext-label">计算公式</span>
        <el-button size="small" data-testid="lc-computed-configure" @click="openFormulaDialog">配置公式</el-button>
      </div>
      <div
        class="lc-computed-summary"
        :class="{ 'is-empty': savedExpression === '' }"
        data-testid="lc-computed-summary"
      >
        {{ savedExpression || '未配置' }}
      </div>
    </div>
    <div
      v-if="formulaStatus"
      class="lc-computed-status"
      :class="`is-${formulaStatus.level}`"
      :data-status="formulaStatus.level"
      data-testid="lc-computed-status"
    >
      {{ formulaStatus.message }}
    </div>
    <template v-if="pickerType">
      <div class="lc-component-ext-title lc-component-ext-subtitle">带出字段</div>
      <p v-if="carryRows.length === 0" class="lc-component-ext-hint">未配置带出映射</p>
      <div
        v-for="(row, index) in carryRows"
        :key="index"
        class="lc-component-ext-carry"
        :data-testid="`lc-ext-carry-row-${index}`"
      >
        <el-select
          :model-value="row.source"
          size="small"
          class="lc-component-ext-source"
          @change="updateCarryRow(index, { source: String($event ?? '') })"
        >
          <el-option v-for="option in sourceOptions" :key="option.value" :label="option.label" :value="option.value" />
        </el-select>
        <el-input
          :model-value="row.target"
          size="small"
          placeholder="目标字段列名"
          @update:model-value="updateCarryRow(index, { target: $event })"
        />
        <el-button size="small" link type="danger" @click="removeCarryRow(index)">移除</el-button>
      </div>
      <el-button size="small" data-testid="lc-ext-carry-add" @click="addCarryRow">添加带出映射</el-button>
    </template>
    <LcFormulaDialog
      v-model="formulaDialogVisible"
      :field-name="activeFieldName"
      :field-label="activeFieldLabel"
      :field-type="rule?.type ?? ''"
      :fields="formulaFields"
      :initial-expression="savedExpression"
      :baseline-formula="activeBaselineFormula"
      @confirm="applyFormula"
    />
  </div>
</template>

<style scoped>
.lc-component-ext {
  margin-top: 12px;
  padding-top: 8px;
  border-top: 1px solid var(--lc-border);
}

.lc-component-ext-title {
  margin-bottom: 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--lc-text);
}

.lc-component-ext-subtitle {
  margin-top: 12px;
}

.lc-component-ext-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}

.lc-component-ext-label {
  flex: none;
  font-size: 12px;
  color: var(--lc-text-2);
}

.lc-component-ext-hint {
  margin: 0 0 6px;
  font-size: 12px;
  color: var(--lc-text-muted);
}

.lc-computed-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 8px;
}

.lc-computed-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.lc-computed-summary {
  padding: 6px 8px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-sm);
  background: var(--lc-surface-sunken);
  color: var(--lc-text);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-all;
}

.lc-computed-summary.is-empty {
  color: var(--lc-text-muted);
  font-family: inherit;
}

.lc-computed-status {
  margin: -2px 0 8px;
  font-size: 12px;
  line-height: 1.5;
  word-break: break-word;
}

.lc-computed-status.is-valid {
  color: var(--lc-success-text);
}

.lc-computed-status.is-error {
  color: var(--lc-danger-text);
}

.lc-computed-status.is-warning {
  color: var(--lc-signal-text);
}

.lc-component-ext-carry {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 6px;
}

.lc-component-ext-source {
  width: 110px;
  flex: none;
}
</style>
