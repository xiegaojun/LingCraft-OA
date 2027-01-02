<script setup lang="ts">
import { computed, inject, onUnmounted, ref, watch, watchEffect, type Ref } from 'vue';
import { collectFormulaFieldsFromRules, type FormulaFieldInput } from '@/utils/formula';
import { analyzeFormulaExpression } from './formula-dialog';
import LcFormulaDialog from './LcFormulaDialog.vue';
import { PICKER_CARRY_SOURCE_OPTIONS } from './form-schema';
import LinkageValueEditor from './LinkageValueEditor.vue';
import {
  CONTROL_ACTION_OPTIONS,
  CONTROL_CONDITION_OPTIONS,
  MAX_CONTROL_RULES,
  MAX_CONTROL_TARGETS,
  hasControlComparisonValue,
  isValuelessControlCondition,
  normalizeControlAction,
  validateControlEntries,
  type ControlEntry,
  type LinkageGuardState,
  type LinkageValueKind,
} from './field-control';

/**
 * 组件页签「LingCraft 扩展」面板：挂在官方右侧属性面板末尾，直接编辑当前激活规则的服务端契约扩展键：
 * - props.lcHidden：隐藏字段（唯一隐藏入口；运行时不渲染/不校验/不入参，不删除列与历史数据）
 * - props.lcComputed：计算公式（右栏显示公式摘要 + 「配置公式」按钮打开可视化弹窗；摘要下方即时显示校验状态）
 * - 组件联动：可视化 + JSON 双向编辑 rule.control（原生联动结构化编辑器已关闭；设计器内部键为 _control，
 *   保存时由设计器还原为 control）；handle 脚本条件只在 JSON 编辑，可视化以只读「脚本条件」保留行展示
 * - props.carryOver：弹窗选择器的带出字段映射（源字段 → 目标字段）
 */
interface ActiveRule {
  type?: string;
  field?: string;
  title?: unknown;
  props?: Record<string, unknown>;
  options?: unknown;
  _control?: unknown;
  control?: unknown;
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

interface LinkageFieldOption {
  name: string;
  label: string;
}

interface LinkageJsonMessage {
  ok: boolean;
  text: string;
}

const designer = inject<DesignerVm>('designer', {});
const linkageGuard = inject<LinkageGuardState>('lcLinkageGuard', {
  jsonDirty: false,
  jsonField: '',
  issues: [],
  focus: null,
});
const linkageNotice = inject<((message: string) => void) | undefined>('lcLinkageNotice', undefined);
const extRoot = ref<HTMLElement | null>(null);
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
  return titleText(rule.value?.title) || '';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function titleText(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (isRecord(value)) {
    if (typeof value['zh-cn'] === 'string' && value['zh-cn'].trim() !== '') return value['zh-cn'].trim();
    for (const entry of Object.values(value)) {
      if (typeof entry === 'string' && entry.trim() !== '') return entry.trim();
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

/* ------------------------- 组件联动（可视化 + JSON） ------------------------- */

const linkageMode = ref<'visual' | 'json'>('visual');
const linkageJsonText = ref('');
const linkageWrittenJson = ref('');
const linkageJsonField = ref('');
const linkageJsonMessage = ref<LinkageJsonMessage | null>(null);
const linkageJsonDirty = computed(
  () => linkageMode.value === 'json' && linkageJsonText.value !== linkageWrittenJson.value,
);

/** 设计器当前全部带字段组件（分组容器递归；字段节点含子表单/表格表单本身，不展开其子字段） */
const linkageFieldOptions = computed<LinkageFieldOption[]>(() => {
  let rules: unknown;
  try {
    rules = designer?.setupState?.getRule?.() ?? [];
  } catch {
    rules = [];
  }
  const fields: LinkageFieldOption[] = [];
  const visit = (nodes: unknown, depth = 0): void => {
    if (!Array.isArray(nodes) || depth > 8) return;
    for (const raw of nodes) {
      if (!isRecord(raw)) continue;
      const name = typeof raw.field === 'string' ? raw.field.trim() : '';
      if (name !== '') fields.push({ name, label: titleText(raw.title) || name });
      const props = isRecord(raw.props) ? raw.props : {};
      if (raw.type === 'subForm' || raw.type === 'group') visit(props.rule, depth + 1);
      if (Array.isArray(raw.children)) visit(raw.children, depth + 1);
      if (Array.isArray(props.columns)) {
        for (const column of props.columns) {
          if (isRecord(column)) visit(column.rule, depth + 1);
        }
      }
    }
  };
  visit(rules);
  return fields;
});

const targetOptions = computed<LinkageFieldOption[]>(() =>
  linkageFieldOptions.value.filter((field) => field.name !== activeFieldName.value),
);

function cloneControlEntry(item: Record<string, unknown>): ControlEntry {
  const entry: ControlEntry = {
    rule: Array.isArray(item.rule) ? item.rule.filter((target): target is string => typeof target === 'string') : [],
  };
  if (typeof item.condition === 'string' && item.condition !== '') entry.condition = item.condition;
  if (item.value !== undefined) entry.value = item.value;
  if (typeof item.method === 'string' && item.method !== '') entry.method = item.method;
  if (typeof item.handle === 'string' && item.handle !== '') entry.handle = item.handle;
  return entry;
}

function rawLinkageEntries(): ControlEntry[] {
  const raw = rule.value?._control ?? rule.value?.control;
  if (!Array.isArray(raw)) return [];
  return raw.filter(isRecord).map(cloneControlEntry);
}

const linkageEntries = computed<ControlEntry[]>(() => rawLinkageEntries());

/** 可视化校验：非判空条件缺少比较值的规则（保存前拦截并定位） */
const linkageIssues = computed(() =>
  linkageEntries.value.flatMap((entry, index) => {
    if (entry.handle || hasControlComparisonValue(entry.condition, entry.value)) return [];
    return [{ index, message: '联动条件缺少比较值' }];
  }),
);

watchEffect(() => {
  linkageGuard.jsonDirty = linkageJsonDirty.value;
  linkageGuard.jsonField = activeFieldName.value;
  linkageGuard.issues = linkageIssues.value;
  linkageGuard.focus = (index?: number) => {
    const root = extRoot.value;
    if (!root) return;
    const target =
      index === undefined
        ? root.querySelector<HTMLElement>('[data-testid="lc-linkage-json"]')
        : root.querySelector<HTMLElement>(`[data-testid="lc-linkage-rule-${index}"]`);
    target?.scrollIntoView({ block: 'center' });
    const input =
      index === undefined
        ? (target as HTMLTextAreaElement | null)
        : target?.querySelector<HTMLElement>('[data-testid^="lc-linkage-value-"]');
    input?.focus();
  };
});

function writeLinkageEntries(entries: ControlEntry[]): void {
  if (!rule.value) return;
  delete rule.value.control;
  if (entries.length > 0) rule.value._control = entries;
  else delete rule.value._control;
}

function updateLinkageEntry(index: number, mutate: (entry: ControlEntry) => void): void {
  const entries = rawLinkageEntries();
  const entry = entries[index];
  if (!entry) return;
  mutate(entry);
  writeLinkageEntries(entries);
}

function addLinkageRule(): void {
  const entries = rawLinkageEntries();
  if (entries.length >= MAX_CONTROL_RULES) return;
  entries.push({ rule: [], condition: '==', value: '', method: 'visible' });
  writeLinkageEntries(entries);
}

function removeLinkageRule(index: number): void {
  const entries = rawLinkageEntries();
  if (index < 0 || index >= entries.length) return;
  entries.splice(index, 1);
  writeLinkageEntries(entries);
}

function conditionOf(entry: ControlEntry): string {
  return entry.condition && entry.condition !== '' ? entry.condition : '==';
}

function onConditionChange(index: number, condition: string): void {
  updateLinkageEntry(index, (entry) => {
    entry.condition = condition;
    if (condition === 'empty' || condition === 'notEmpty') {
      delete entry.value;
    } else if (condition === 'between') {
      if (!Array.isArray(entry.value) || entry.value.length !== 2) {
        entry.value = ['', ''];
      }
    } else if (condition === 'in' || condition === 'notIn') {
      if (!Array.isArray(entry.value)) {
        entry.value = entry.value === undefined || entry.value === '' ? [] : [entry.value];
      }
    } else if (Array.isArray(entry.value)) {
      entry.value = entry.value[0] ?? '';
    } else if (entry.value === undefined) {
      entry.value = '';
    }
  });
}

function onMethodChange(index: number, method: unknown): void {
  updateLinkageEntry(index, (entry) => {
    entry.method = normalizeControlAction(method);
  });
}

function onValueChange(index: number, value: unknown): void {
  updateLinkageEntry(index, (entry) => {
    entry.value = value;
  });
}

function betweenPart(value: unknown, part: 0 | 1): unknown {
  if (Array.isArray(value)) return value[part] ?? '';
  return '';
}

function onBetweenValueChange(index: number, part: 0 | 1, value: unknown): void {
  updateLinkageEntry(index, (entry) => {
    const parts = Array.isArray(entry.value) ? [...entry.value] : ['', ''];
    parts[part] = value;
    entry.value = [parts[0] ?? '', parts[1] ?? ''];
  });
}

function onTargetsChange(index: number, values: unknown): void {
  const list = Array.isArray(values) ? values.filter((item): item is string => typeof item === 'string') : [];
  const unique = [...new Set(list)].slice(0, MAX_CONTROL_TARGETS);
  updateLinkageEntry(index, (entry) => {
    entry.rule = unique;
  });
}

function targetChoices(entry: ControlEntry): LinkageFieldOption[] {
  const choices = targetOptions.value.slice();
  for (const target of entry.rule) {
    if (!choices.some((field) => field.name === target)) {
      choices.push({ name: target, label: `${target}（不存在）` });
    }
  }
  return choices;
}

function targetOptionDisabled(entry: ControlEntry, name: string): boolean {
  return entry.rule.length >= MAX_CONTROL_TARGETS && !entry.rule.includes(name);
}

/** 比较值输入形态：按当前触发组件类型适配 */
const linkageValueKind = computed<LinkageValueKind>(() => {
  const type = rule.value?.type ?? '';
  if (type === 'inputNumber' || type === 'rate' || type === 'slider') return 'number';
  if (type === 'switch') return 'boolean';
  if (
    type === 'select' ||
    type === 'radio' ||
    type === 'checkbox' ||
    type === 'lcSegmented' ||
    type === 'lcDataSelect' ||
    type === 'cascader' ||
    type === 'elTreeSelect' ||
    type === 'tree'
  ) {
    return 'option';
  }
  if (type === 'datePicker') {
    const dateType = typeof rule.value?.props?.type === 'string' ? rule.value.props.type : '';
    if (dateType === 'datetime') return 'datetime';
    if (dateType === 'daterange' || dateType === 'datetimerange') return 'text';
    return 'date';
  }
  if (type === 'timePicker') {
    return rule.value?.props?.isRange === true ? 'text' : 'time';
  }
  return 'text';
});

const linkageValueOptions = computed<Array<{ label: string; value: string | number }>>(() => {
  const raw = Array.isArray(rule.value?.options)
    ? rule.value.options
    : Array.isArray(rule.value?.props?.options)
      ? rule.value.props.options
      : [];
  const options: Array<{ label: string; value: string | number }> = [];
  const visit = (items: unknown[], depth: number): void => {
    if (depth > 4) return;
    for (const item of items) {
      if (!isRecord(item)) continue;
      const value = item.value ?? item.key ?? item.id;
      if (typeof value === 'string' || typeof value === 'number') {
        options.push({ label: titleText(item.label) || String(value), value });
      }
      if (Array.isArray(item.children)) visit(item.children, depth + 1);
    }
  };
  visit(raw, 0);
  return options;
});

function valuePlaceholder(condition: string): string {
  if (condition === 'pattern') return '正则表达式，如 ^A\\d+$';
  if (condition === 'in' || condition === 'notIn') return '输入后回车添加多个值';
  return '比较值';
}

function resetLinkageState(): void {
  linkageMode.value = 'visual';
  linkageJsonText.value = '';
  linkageWrittenJson.value = '';
  linkageJsonMessage.value = null;
}

watch(
  () => rule.value,
  () => resetLinkageState(),
);

// 上游属性面板按 activeRule._fc_id 加 key：切换组件/撤销重做时本组件会卸载；
// 若 JSON 尚未写回，明确提示用户，避免静默丢弃编辑内容。
onUnmounted(() => {
  if (linkageJsonDirty.value) {
    linkageNotice?.(
      `字段「${linkageJsonField.value || activeFieldName.value}」的联动 JSON 尚未写回，切换后该编辑未生效`,
    );
  }
  // 卸载后 watchEffect 已停止，残留脏标记会误阻后续保存并给出不可执行的提示
  linkageGuard.jsonDirty = false;
  linkageGuard.jsonField = '';
  linkageGuard.issues = [];
  linkageGuard.focus = null;
});

function onJsonTextUpdate(value: string): void {
  linkageJsonText.value = value;
  if (value !== linkageWrittenJson.value && linkageJsonMessage.value?.ok) {
    linkageJsonMessage.value = null;
  }
}

function switchLinkageMode(mode: 'visual' | 'json'): void {
  if (linkageMode.value === mode) return;
  if (mode === 'json') {
    linkageJsonField.value = activeFieldName.value;
    linkageWrittenJson.value = JSON.stringify(linkageEntries.value, null, 2);
    linkageJsonText.value = linkageWrittenJson.value;
    linkageJsonMessage.value = null;
    linkageMode.value = 'json';
    return;
  }
  applyLinkageJson(true);
}

function formatLinkageJson(): void {
  try {
    const parsed: unknown = JSON.parse(linkageJsonText.value);
    linkageJsonText.value = JSON.stringify(parsed, null, 2);
    linkageJsonMessage.value = {
      ok: true,
      text: linkageJsonDirty.value ? '已格式化（尚未写回）' : '已格式化',
    };
  } catch (error) {
    linkageJsonMessage.value = {
      ok: false,
      text: `JSON 语法错误：${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** 校验 JSON 并写回 rule._control；校验失败报错且不回写（原规则保持不变） */
function applyLinkageJson(switchToVisual: boolean): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(linkageJsonText.value);
  } catch (error) {
    linkageJsonMessage.value = {
      ok: false,
      text: `JSON 语法错误：${error instanceof Error ? error.message : String(error)}（已保留原规则，未回写）`,
    };
    return;
  }
  const result = validateControlEntries(parsed, {
    sourceField: activeFieldName.value,
    fieldNames: linkageFieldOptions.value.map((field) => field.name),
  });
  if (!result.ok) {
    linkageJsonMessage.value = { ok: false, text: `校验失败：${result.error}（已保留原规则，未回写）` };
    return;
  }
  writeLinkageEntries(result.entries);
  linkageWrittenJson.value = JSON.stringify(result.entries, null, 2);
  linkageJsonText.value = linkageWrittenJson.value;
  if (switchToVisual) {
    linkageJsonMessage.value = null;
    linkageMode.value = 'visual';
  } else {
    linkageJsonMessage.value = { ok: true, text: '✓ 已校验通过并同步到规则' };
  }
}

function openFormulaDialog(): void {
  if (!rule.value || activeFieldName.value === '') return;
  formulaDialogVisible.value = true;
}

function applyFormula(expression: string): void {
  lcComputed.value = expression;
}

/* ------------------------- 带出字段 ------------------------- */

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
  <div v-if="rule && isField" ref="extRoot" class="lc-component-ext" data-testid="lc-component-ext">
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

    <div class="lc-linkage-section" data-testid="lc-linkage-section">
      <div class="lc-linkage-head">
        <span class="lc-component-ext-title lc-linkage-title">组件联动</span>
        <div class="lc-linkage-mode" role="tablist" aria-label="联动配置模式">
          <button
            type="button"
            class="lc-linkage-mode-btn"
            :class="{ 'is-active': linkageMode === 'visual' }"
            role="tab"
            :aria-selected="linkageMode === 'visual'"
            data-testid="lc-linkage-mode-visual"
            @click="switchLinkageMode('visual')"
          >
            可视化
          </button>
          <button
            type="button"
            class="lc-linkage-mode-btn"
            :class="{ 'is-active': linkageMode === 'json' }"
            role="tab"
            :aria-selected="linkageMode === 'json'"
            data-testid="lc-linkage-mode-json"
            @click="switchLinkageMode('json')"
          >
            JSON
          </button>
        </div>
      </div>

      <template v-if="linkageMode === 'visual'">
        <p v-if="linkageEntries.length === 0" class="lc-component-ext-hint" data-testid="lc-linkage-empty">
          未配置联动规则
        </p>
        <div
          v-for="(entry, index) in linkageEntries"
          :key="index"
          class="lc-linkage-card"
          :class="{ 'is-invalid': linkageIssues.some((issue) => issue.index === index) }"
          :data-testid="`lc-linkage-rule-${index}`"
        >
          <template v-if="entry.handle">
            <div class="lc-linkage-card-head">
              <span class="lc-linkage-script-tag">脚本条件</span>
              <span class="lc-linkage-script-hint">仅可在 JSON 中编辑</span>
              <el-button
                size="small"
                link
                type="danger"
                class="lc-linkage-remove"
                :data-testid="`lc-linkage-remove-${index}`"
                @click="removeLinkageRule(index)"
              >
                删除
              </el-button>
            </div>
            <div class="lc-linkage-script-code" :title="entry.handle">{{ entry.handle }}</div>
          </template>
          <template v-else>
            <div class="lc-linkage-line">
              <span class="lc-linkage-text">当 本组件的值</span>
              <el-select
                :model-value="conditionOf(entry)"
                size="small"
                class="lc-linkage-condition"
                :data-testid="`lc-linkage-condition-${index}`"
                @update:model-value="onConditionChange(index, String($event ?? '=='))"
              >
                <el-option
                  v-for="option in CONTROL_CONDITION_OPTIONS"
                  :key="option.value"
                  :label="option.label"
                  :value="option.value"
                />
              </el-select>
              <el-button
                size="small"
                link
                type="danger"
                class="lc-linkage-remove"
                :data-testid="`lc-linkage-remove-${index}`"
                @click="removeLinkageRule(index)"
              >
                删除
              </el-button>
            </div>
            <div v-if="!isValuelessControlCondition(conditionOf(entry))" class="lc-linkage-line">
              <template v-if="conditionOf(entry) === 'between'">
                <LinkageValueEditor
                  :kind="linkageValueKind"
                  :model-value="betweenPart(entry.value, 0)"
                  :options="linkageValueOptions"
                  placeholder="最小值"
                  :testid="`lc-linkage-value-${index}-0`"
                  @update:model-value="onBetweenValueChange(index, 0, $event)"
                />
                <span class="lc-linkage-sep">至</span>
                <LinkageValueEditor
                  :kind="linkageValueKind"
                  :model-value="betweenPart(entry.value, 1)"
                  :options="linkageValueOptions"
                  placeholder="最大值"
                  :testid="`lc-linkage-value-${index}-1`"
                  @update:model-value="onBetweenValueChange(index, 1, $event)"
                />
              </template>
              <LinkageValueEditor
                v-else
                :kind="linkageValueKind"
                :mode="conditionOf(entry) === 'in' || conditionOf(entry) === 'notIn' ? 'list' : 'scalar'"
                :model-value="entry.value"
                :options="linkageValueOptions"
                :placeholder="valuePlaceholder(conditionOf(entry))"
                :testid="`lc-linkage-value-${index}`"
                @update:model-value="onValueChange(index, $event)"
              />
            </div>
            <div
              v-if="linkageIssues.some((issue) => issue.index === index)"
              class="lc-linkage-value-error"
              :data-testid="`lc-linkage-value-error-${index}`"
            >
              联动条件缺少比较值
            </div>
          </template>
          <div class="lc-linkage-line">
            <span class="lc-linkage-text">则</span>
            <el-select
              :model-value="normalizeControlAction(entry.method)"
              size="small"
              class="lc-linkage-method"
              :data-testid="`lc-linkage-method-${index}`"
              @update:model-value="onMethodChange(index, $event)"
            >
              <el-option
                v-for="option in CONTROL_ACTION_OPTIONS"
                :key="option.value"
                :label="option.label"
                :value="option.value"
              />
            </el-select>
            <span class="lc-linkage-text">目标字段</span>
          </div>
          <el-select
            :model-value="entry.rule"
            size="small"
            multiple
            collapse-tags
            collapse-tags-tooltip
            filterable
            class="lc-linkage-targets"
            placeholder="选择目标字段（最多 20 个）"
            :data-testid="`lc-linkage-targets-${index}`"
            @update:model-value="onTargetsChange(index, $event)"
          >
            <el-option
              v-for="field in targetChoices(entry)"
              :key="field.name"
              :label="field.label"
              :value="field.name"
              :disabled="targetOptionDisabled(entry, field.name)"
            />
          </el-select>
        </div>
        <div class="lc-linkage-footer">
          <el-button
            size="small"
            :disabled="linkageEntries.length >= MAX_CONTROL_RULES"
            data-testid="lc-linkage-add"
            @click="addLinkageRule"
          >
            添加规则
          </el-button>
          <span class="lc-linkage-count" data-testid="lc-linkage-count">
            {{ linkageEntries.length }} / {{ MAX_CONTROL_RULES }} 条
          </span>
        </div>
      </template>

      <template v-else>
        <p class="lc-component-ext-hint">
          直接编辑 rule.control JSON；支持 handle（$FNX: 脚本）自定义条件。校验通过才会写回。
        </p>
        <el-input
          :model-value="linkageJsonText"
          type="textarea"
          :rows="10"
          resize="vertical"
          spellcheck="false"
          class="lc-linkage-json-input"
          data-testid="lc-linkage-json"
          @update:model-value="onJsonTextUpdate"
        />
        <div v-if="linkageJsonDirty" class="lc-linkage-json-dirty" data-testid="lc-linkage-json-dirty">
          当前内容尚未写回规则，请点击「校验并写回」
        </div>
        <div class="lc-linkage-json-actions">
          <el-button size="small" data-testid="lc-linkage-json-format" @click="formatLinkageJson">格式化</el-button>
          <el-button size="small" type="primary" data-testid="lc-linkage-json-apply" @click="applyLinkageJson(false)">
            校验并写回
          </el-button>
        </div>
        <div
          v-if="linkageJsonMessage"
          class="lc-linkage-json-msg"
          :class="linkageJsonMessage.ok ? 'is-ok' : 'is-error'"
          :data-testid="linkageJsonMessage.ok ? 'lc-linkage-json-ok' : 'lc-linkage-json-error'"
        >
          {{ linkageJsonMessage.text }}
        </div>
      </template>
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
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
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

.lc-linkage-section {
  margin-top: 12px;
  padding-top: 8px;
  border-top: 1px solid var(--lc-border);
}

.lc-linkage-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}

.lc-linkage-title {
  margin-bottom: 0;
}

.lc-linkage-mode {
  display: inline-flex;
  flex: none;
  padding: 2px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-sm);
  background: var(--lc-surface-sunken);
}

.lc-linkage-mode-btn {
  appearance: none;
  border: none;
  background: transparent;
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 12px;
  line-height: 18px;
  color: var(--lc-text-3);
  cursor: pointer;
  transition:
    background-color 150ms ease-out,
    color 150ms ease-out;
}

.lc-linkage-mode-btn:hover {
  color: var(--lc-text);
}

.lc-linkage-mode-btn.is-active {
  background: var(--lc-signal-soft);
  color: var(--lc-signal-text);
}

.lc-linkage-mode-btn:focus-visible {
  outline: 2px solid var(--lc-signal);
  outline-offset: 1px;
}

.lc-linkage-card {
  margin-bottom: 8px;
  padding: 8px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-sm);
  background: var(--lc-surface-raised);
}

.lc-linkage-card-head {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 6px;
}

.lc-linkage-script-tag {
  flex: none;
  padding: 1px 6px;
  border: 1px solid var(--lc-signal);
  border-radius: 4px;
  font-size: 11px;
  line-height: 18px;
  color: var(--lc-signal-text);
  background: var(--lc-signal-soft);
}

.lc-linkage-script-hint {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: 11px;
  color: var(--lc-text-muted);
  white-space: nowrap;
  text-overflow: ellipsis;
}

.lc-linkage-script-code {
  margin-bottom: 6px;
  padding: 4px 6px;
  border-radius: 4px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  line-height: 1.5;
  color: var(--lc-text-2);
  background: var(--lc-surface-sunken);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.lc-linkage-line {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  margin-bottom: 6px;
}

.lc-linkage-text {
  flex: none;
  font-size: 12px;
  color: var(--lc-text-2);
  white-space: nowrap;
}

.lc-linkage-condition {
  width: 100px;
  flex: none;
}

.lc-linkage-method {
  width: 84px;
  flex: none;
}

.lc-linkage-remove {
  flex: none;
  margin-left: auto;
}

.lc-linkage-targets {
  width: 100%;
}

.lc-linkage-sep {
  flex: none;
  font-size: 12px;
  color: var(--lc-text-muted);
}

.lc-linkage-line :deep(.lc-linkage-editor) {
  flex: 1;
  width: auto;
  min-width: 0;
}

.lc-linkage-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.lc-linkage-count {
  font-size: 12px;
  color: var(--lc-text-muted);
}

.lc-linkage-json-input :deep(.el-textarea__inner) {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 1.5;
}

.lc-linkage-json-actions {
  display: flex;
  gap: 8px;
  margin-top: 8px;
}

.lc-linkage-json-msg {
  margin-top: 8px;
  padding: 6px 8px;
  border-radius: var(--lc-radius-sm);
  font-size: 12px;
  line-height: 1.5;
  word-break: break-word;
}

.lc-linkage-json-msg.is-ok {
  color: var(--lc-success-text);
  background: var(--lc-success-soft);
  border: 1px solid var(--lc-success-border);
}

.lc-linkage-json-msg.is-error {
  color: var(--lc-danger-text);
  background: var(--lc-danger-bg);
  border: 1px solid var(--lc-danger-border);
}

.lc-linkage-json-dirty {
  margin-top: 8px;
  padding: 6px 8px;
  border-radius: var(--lc-radius-sm);
  font-size: 12px;
  line-height: 1.5;
  color: var(--lc-warning);
  background: var(--lc-surface-sunken);
  border: 1px solid var(--lc-border);
}

.lc-linkage-card.is-invalid {
  border-color: var(--lc-danger-border);
  background: var(--lc-danger-bg);
}

.lc-linkage-value-error {
  margin-top: 4px;
  font-size: 12px;
  color: var(--lc-danger-text);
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

@media (prefers-reduced-motion: reduce) {
  .lc-linkage-mode-btn {
    transition: none;
  }
}
</style>
