<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue';
import { ElMessageBox } from 'element-plus';
import { FORMULA_FUNCTIONS, evaluateFormula, type FormulaFieldInput } from '@/utils/formula';
import {
  FORMULA_FUNCTION_GROUP_LABELS,
  FORMULA_FUNCTION_GROUP_ORDER,
  FORMULA_FUNCTION_META,
  WIZARD_JOIN_OPTIONS,
  WIZARD_OPERATOR_OPTIONS,
  analyzeFormulaExpression,
  buildWizardFormula,
  defaultWizardState,
  formulaFieldTypeLabel,
  formulaFunctionSnippet,
  formulaSampleValue,
  formulaTrialScopeValue,
  highlightFormula,
  isUnaryWizardOperator,
  parseSingleIfFormula,
  type FormulaFunctionGroup,
  type WizardCondition,
  type WizardState,
} from './formula-dialog';

/**
 * 计算公式可视化配置弹窗（#112）：
 * - 左侧「字段 / 函数」页签：字段仅主表单字段（排除当前字段，中文名+列名+类型标签，可搜索），
 *   函数为 35 个白名单函数（逻辑/数学/文本/日期分组，带签名与中文说明）；点击在光标处插入（函数插入骨架）；
 * - 右侧「表达式 / IF 条件向导」：表达式模式有运算符快捷条、多行等宽编辑区（函数/字段着色、未知标识符标红）、
 *   实时校验（语法错误与位置、未知字段、自引用、循环引用；有错误时「确定」禁用；未修改旧公式警告不阻断）
 *   与可展开试算区；IF 条件向导支持且/或多条件（含为空/不为空）、满足/不满足返回值、实时预览与「应用到公式」；
 * - 公式仍写回 `props.lcComputed` 字符串（空则删除），不改存储格式与语法；取消不改动已保存公式。
 */
interface Props {
  modelValue: boolean;
  /** 当前字段列名 */
  fieldName: string;
  /** 当前字段中文名（缺省回退列名） */
  fieldLabel: string;
  /** 当前字段组件类型（rule.type） */
  fieldType: string;
  /** 主表单全部字段（含当前字段；仅用于校验与试算，左侧列表排除当前字段） */
  fields: FormulaFieldInput[];
  /** 当前已保存的公式（打开弹窗时的初始草稿） */
  initialExpression: string;
  /** 既有已保存定义中的该字段公式基线（用于识别「未修改的旧公式」） */
  baselineFormula: string;
}

const props = defineProps<Props>();

const emit = defineEmits<{
  'update:modelValue': [visible: boolean];
  confirm: [expression: string];
}>();

const FORMULA_OPERATORS = ['+', '-', '*', '/', '%', '(', ')', ',', '>', '>=', '<', '<=', '=', '!=', '&&', '||'];

type EditMode = 'expression' | 'wizard';
type LeftTab = 'fields' | 'functions';

const draft = ref('');
const mode = ref<EditMode>('expression');
const leftTab = ref<LeftTab>('fields');
const search = ref('');
const trialOpen = ref(false);
const trialValues = reactive<Record<string, string>>({});
const textareaRef = ref<HTMLTextAreaElement | null>(null);
const highlightRef = ref<HTMLElement | null>(null);
const wizard = reactive<WizardState>({
  join: 'and',
  conditions: [{ left: '', op: '>', right: '0' }],
  thenExpr: '',
  elseExpr: '0',
});

const availableFields = computed<FormulaFieldInput[]>(() =>
  props.fields.filter((field) => field.name !== props.fieldName),
);

const filteredFields = computed<FormulaFieldInput[]>(() => {
  const keyword = search.value.trim().toLowerCase();
  if (keyword === '') return availableFields.value;
  return availableFields.value.filter(
    (field) => (field.label ?? '').toLowerCase().includes(keyword) || field.name.toLowerCase().includes(keyword),
  );
});

const filteredFunctionGroups = computed<
  Array<{
    group: FormulaFunctionGroup;
    label: string;
    items: Array<{ name: string; signature: string; description: string }>;
  }>
>(() => {
  const keyword = search.value.trim().toLowerCase();
  const groups: Array<{
    group: FormulaFunctionGroup;
    label: string;
    items: Array<{ name: string; signature: string; description: string }>;
  }> = [];
  for (const group of FORMULA_FUNCTION_GROUP_ORDER) {
    const items = Object.keys(FORMULA_FUNCTIONS)
      .filter((name) => (FORMULA_FUNCTION_META[name]?.group ?? 'logic') === group)
      .map((name) => {
        const meta = FORMULA_FUNCTION_META[name] ?? { group, signature: `${name}()`, description: '' };
        return { name, signature: meta.signature, description: meta.description };
      })
      .filter(
        (item) =>
          keyword === '' ||
          item.name.toLowerCase().includes(keyword) ||
          item.signature.toLowerCase().includes(keyword) ||
          item.description.toLowerCase().includes(keyword),
      );
    if (items.length > 0) {
      groups.push({ group, label: FORMULA_FUNCTION_GROUP_LABELS[group], items });
    }
  }
  return groups;
});

const analysis = computed(() =>
  analyzeFormulaExpression(draft.value, props.fields, props.fieldName, props.baselineFormula),
);

const fieldNameSet = computed(() => new Set([...props.fields.map((field) => field.name), props.fieldName]));
const highlightTokens = computed(() => highlightFormula(draft.value, fieldNameSet.value));

const referencedFields = computed<FormulaFieldInput[]>(() => {
  const byName = new Map(props.fields.map((field) => [field.name, field]));
  const list: FormulaFieldInput[] = [];
  for (const identifier of analysis.value.identifiers) {
    const field = byName.get(identifier);
    if (field && field.name !== props.fieldName) list.push(field);
  }
  return list;
});

const trialHint = computed(() => {
  if (analysis.value.empty) return '未配置公式，暂无可试算结果';
  if (analysis.value.blocking.length > 0) return '公式存在错误，无法试算，请先修正表达式';
  return '';
});

function trialValue(field: FormulaFieldInput): string {
  const stored = trialValues[field.name];
  return stored === undefined ? formulaSampleValue(field.type ?? '') : stored;
}

function onTrialInput(name: string, event: Event): void {
  trialValues[name] = (event.target as HTMLInputElement).value;
}

const trialResultText = computed(() => {
  if (trialHint.value !== '') return '';
  const scope: Record<string, unknown> = {};
  for (const field of referencedFields.value) {
    scope[field.name] = formulaTrialScopeValue(trialValue(field));
  }
  const result = evaluateFormula(analysis.value.trimmed, scope);
  if (result === undefined || (typeof result === 'number' && !Number.isFinite(result))) {
    return '计算失败（请检查引用字段或测试值）';
  }
  if (typeof result === 'boolean') return result ? 'true' : 'false';
  if (result === null) return 'null';
  if (typeof result === 'object') return JSON.stringify(result);
  return String(result);
});

const wizardExpression = computed(() => buildWizardFormula(wizard));
const wizardAnalysis = computed(() =>
  analyzeFormulaExpression(wizardExpression.value, props.fields, props.fieldName, ''),
);

const wizardErrorText = computed(() => wizardAnalysis.value.blocking.map((issue) => issue.message).join('；'));

const footerStatus = computed(() => {
  if (mode.value === 'wizard') {
    if (wizardAnalysis.value.blocking.length > 0) return '向导公式存在错误，修正后才能确定';
    return '✓ 确定后将应用当前向导公式并保存';
  }
  if (analysis.value.blocking.length > 0) return '存在错误，修正后才能确定';
  if (analysis.value.warnings.length > 0) return '存在旧公式警告，本次未修改，仍可确定保存';
  if (analysis.value.empty) return '未配置公式，确定后清除该字段的计算公式';
  return '✓ 校验通过，可保存';
});

const confirmDisabled = computed(() =>
  mode.value === 'wizard' ? wizardAnalysis.value.blocking.length > 0 : analysis.value.blocking.length > 0,
);

function syncHighlightScroll(): void {
  const textarea = textareaRef.value;
  const pre = highlightRef.value;
  if (!textarea || !pre) return;
  pre.scrollTop = textarea.scrollTop;
  pre.scrollLeft = textarea.scrollLeft;
}

function focusTextarea(position?: number): void {
  void nextTick(() => {
    const textarea = textareaRef.value;
    if (!textarea) return;
    textarea.focus();
    const pos = position ?? textarea.value.length;
    textarea.setSelectionRange(pos, pos);
    syncHighlightScroll();
  });
}

function insertSnippet(snippet: string, cursorOffsetBack = 0): void {
  const textarea = textareaRef.value;
  if (!textarea) {
    draft.value += snippet;
    return;
  }
  const start = textarea.selectionStart ?? draft.value.length;
  const end = textarea.selectionEnd ?? draft.value.length;
  draft.value = draft.value.slice(0, start) + snippet + draft.value.slice(end);
  focusTextarea(start + snippet.length - cursorOffsetBack);
}

function insertFunction(name: string): void {
  const { text, cursorOffsetBack } = formulaFunctionSnippet(name);
  insertSnippet(text, cursorOffsetBack);
}

function selectLeftTab(tab: LeftTab): void {
  if (leftTab.value === tab) return;
  leftTab.value = tab;
  search.value = '';
}

function addWizardCondition(): void {
  const condition: WizardCondition = { left: availableFields.value[0]?.name ?? '', op: '>', right: '0' };
  wizard.conditions.push(condition);
}

function removeWizardCondition(index: number): void {
  if (wizard.conditions.length <= 1) return;
  wizard.conditions.splice(index, 1);
}

function applyWizard(): void {
  if (wizardAnalysis.value.blocking.length > 0) return;
  draft.value = wizardExpression.value;
  mode.value = 'expression';
  focusTextarea();
}

async function switchMode(next: EditMode): Promise<void> {
  if (next === mode.value) return;
  if (next === 'expression') {
    mode.value = 'expression';
    focusTextarea();
    return;
  }
  const expression = draft.value.trim();
  if (expression === '') {
    Object.assign(wizard, defaultWizardState(availableFields.value));
    mode.value = 'wizard';
    return;
  }
  const parsed = parseSingleIfFormula(expression);
  if (parsed) {
    Object.assign(wizard, parsed);
    mode.value = 'wizard';
    return;
  }
  try {
    await ElMessageBox.confirm(
      '当前公式不是单个 IF(...) 公式，切换到 IF 条件向导并应用后将替换现有表达式。是否继续？',
      '切换 IF 条件向导',
      { type: 'warning', confirmButtonText: '继续切换', cancelButtonText: '取消' },
    );
  } catch {
    return;
  }
  Object.assign(wizard, defaultWizardState(availableFields.value));
  mode.value = 'wizard';
}

function handleCancel(): void {
  emit('update:modelValue', false);
}

function handleConfirm(): void {
  if (confirmDisabled.value) return;
  const expression = (mode.value === 'wizard' ? wizardExpression.value : draft.value).trim();
  emit('confirm', expression);
  emit('update:modelValue', false);
}

watch(
  () => props.modelValue,
  (visible) => {
    if (!visible) return;
    draft.value = props.initialExpression.trim();
    mode.value = 'expression';
    leftTab.value = 'fields';
    search.value = '';
    trialOpen.value = false;
    for (const key of Object.keys(trialValues)) delete trialValues[key];
    const parsed = draft.value ? parseSingleIfFormula(draft.value) : null;
    Object.assign(wizard, parsed ?? defaultWizardState(availableFields.value));
    void nextTick(() => syncHighlightScroll());
  },
  { immediate: true },
);
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    title="配置计算公式"
    width="900px"
    top="6vh"
    append-to-body
    :close-on-click-modal="false"
    class="lc-formula-dialog"
    data-testid="lc-formula-dialog"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="lc-formula" data-testid="lc-formula">
      <div class="lc-formula-target">
        <span class="lc-formula-hint">结果写入</span>
        <span class="lc-formula-target-tag">
          {{ fieldLabel || fieldName }} <code>{{ fieldName }}</code>
          <span class="lc-formula-target-type">{{ formulaFieldTypeLabel(fieldType) }}</span>
        </span>
        <span class="lc-formula-hint">该字段值由公式自动计算并置为只读；支持取消 / 确定</span>
      </div>

      <div class="lc-formula-body">
        <aside class="lc-formula-side">
          <div class="lc-formula-seg" role="tablist" aria-label="字段与函数">
            <button
              type="button"
              role="tab"
              class="lc-formula-seg-btn"
              :class="{ 'is-active': leftTab === 'fields' }"
              :aria-selected="leftTab === 'fields'"
              data-testid="lc-formula-tab-fields"
              @click="selectLeftTab('fields')"
            >
              字段
            </button>
            <button
              type="button"
              role="tab"
              class="lc-formula-seg-btn"
              :class="{ 'is-active': leftTab === 'functions' }"
              :aria-selected="leftTab === 'functions'"
              data-testid="lc-formula-tab-functions"
              @click="selectLeftTab('functions')"
            >
              函数
            </button>
          </div>
          <input
            v-model="search"
            type="search"
            class="lc-formula-text lc-formula-search"
            :placeholder="leftTab === 'fields' ? '搜索字段…' : '搜索函数…'"
            aria-label="搜索字段或函数"
            data-testid="lc-formula-search"
          />

          <div class="lc-formula-list">
            <template v-if="leftTab === 'fields'">
              <button
                v-for="field in filteredFields"
                :key="field.name"
                type="button"
                class="lc-formula-field-item"
                :data-field="field.name"
                title="点击插入到公式光标处"
                data-testid="lc-formula-field-item"
                @click="insertSnippet(field.name)"
              >
                <span class="lc-formula-field-label">{{ field.label || field.name }}</span>
                <span class="lc-formula-field-meta">
                  <code class="lc-formula-field-name">{{ field.name }}</code>
                  <span class="lc-formula-type-tag">{{ formulaFieldTypeLabel(field.type ?? '') }}</span>
                </span>
              </button>
              <p v-if="filteredFields.length === 0" class="lc-formula-empty">未找到匹配的字段</p>
              <p class="lc-formula-side-note">
                当前字段「{{ fieldLabel || fieldName }}」已排除，防自引用；子表单子字段不列入。
              </p>
            </template>
            <template v-else>
              <template v-for="group in filteredFunctionGroups" :key="group.group">
                <div class="lc-formula-group-title" data-testid="lc-formula-function-group">{{ group.label }}</div>
                <button
                  v-for="item in group.items"
                  :key="item.name"
                  type="button"
                  class="lc-formula-fn-item"
                  :data-function="item.name"
                  title="点击插入函数骨架"
                  data-testid="lc-formula-function-item"
                  @click="insertFunction(item.name)"
                >
                  <span class="lc-formula-fn-signature">{{ item.signature }}</span>
                  <span class="lc-formula-fn-desc">{{ item.description }}</span>
                </button>
              </template>
              <p v-if="filteredFunctionGroups.length === 0" class="lc-formula-empty">未找到匹配的函数</p>
            </template>
          </div>
        </aside>

        <section class="lc-formula-main">
          <div class="lc-formula-seg lc-formula-seg-mode" role="tablist" aria-label="编辑模式">
            <button
              type="button"
              role="tab"
              class="lc-formula-seg-btn"
              :class="{ 'is-active': mode === 'expression' }"
              :aria-selected="mode === 'expression'"
              data-testid="lc-formula-mode-expression"
              @click="switchMode('expression')"
            >
              表达式
            </button>
            <button
              type="button"
              role="tab"
              class="lc-formula-seg-btn"
              :class="{ 'is-active': mode === 'wizard' }"
              :aria-selected="mode === 'wizard'"
              data-testid="lc-formula-mode-wizard"
              @click="switchMode('wizard')"
            >
              IF 条件向导
            </button>
          </div>

          <template v-if="mode === 'expression'">
            <p class="lc-formula-hint">
              支持 + - * / %、比较、&amp;&amp; || !、三元 ? : 与 35
              个白名单函数；点击下方按钮或左侧字段/函数在光标处插入。
            </p>
            <div class="lc-formula-op-bar" data-testid="lc-formula-op-bar">
              <button
                v-for="operator in FORMULA_OPERATORS"
                :key="operator"
                type="button"
                class="lc-formula-op"
                :data-op="operator"
                data-testid="lc-formula-op"
                @click="insertSnippet(operator)"
              >
                {{ operator }}
              </button>
            </div>

            <div class="lc-formula-editor">
              <pre
                ref="highlightRef"
                class="lc-formula-highlight"
                aria-hidden="true"
                data-testid="lc-formula-highlight"
              ><span
                v-for="(token, index) in highlightTokens"
                :key="index"
                :class="`tok-${token.kind}`"
              >{{ token.text }}</span></pre>
              <textarea
                ref="textareaRef"
                v-model="draft"
                class="lc-formula-input"
                rows="4"
                spellcheck="false"
                placeholder="如 ROUND(amount * 1.1, 2)"
                aria-label="计算公式表达式"
                data-testid="lc-formula-input"
                @scroll="syncHighlightScroll"
              ></textarea>
            </div>
            <p class="lc-formula-legend">
              实时着色：<span class="tok-fn">函数</span> / <span class="tok-field">字段</span> /
              <span class="tok-bad">未知标识符</span>
            </p>

            <div v-if="analysis.blocking.length > 0" class="lc-formula-alert is-error" data-testid="lc-formula-errors">
              <div v-for="(issue, index) in analysis.blocking" :key="index">✗ {{ issue.message }}</div>
            </div>
            <div
              v-else-if="analysis.warnings.length > 0"
              class="lc-formula-alert is-warn"
              data-testid="lc-formula-warnings"
            >
              <div v-for="(issue, index) in analysis.warnings" :key="index">
                ⚠ 旧公式未修改，存在警告：{{ issue.message }}
              </div>
            </div>
            <div v-else-if="!analysis.empty" class="lc-formula-alert is-ok" data-testid="lc-formula-valid">
              ✓ 公式有效 · 引用字段：{{ analysis.identifiers.join('、') || '无' }}
            </div>
            <div v-else class="lc-formula-alert is-info" data-testid="lc-formula-empty-hint">
              未配置公式（确定后清除该字段的计算公式）
            </div>

            <div class="lc-formula-trial">
              <button
                type="button"
                class="lc-formula-trial-toggle"
                :aria-expanded="trialOpen"
                data-testid="lc-formula-trial-toggle"
                @click="trialOpen = !trialOpen"
              >
                {{ trialOpen ? '▾' : '▸' }} 试算（用测试值立即验证公式结果）
              </button>
              <div v-if="trialOpen" class="lc-formula-trial-body" data-testid="lc-formula-trial">
                <p v-if="trialHint" class="lc-formula-hint" data-testid="lc-formula-trial-hint">{{ trialHint }}</p>
                <template v-else>
                  <div v-if="referencedFields.length > 0" class="lc-formula-trial-inputs">
                    <label v-for="field in referencedFields" :key="field.name" class="lc-formula-trial-field">
                      <span class="lc-formula-trial-name">
                        {{ field.label || field.name }} <code>{{ field.name }}</code>
                      </span>
                      <input
                        :value="trialValue(field)"
                        type="text"
                        class="lc-formula-text lc-formula-trial-input"
                        :aria-label="`${field.label || field.name} 测试值`"
                        :data-testid="`lc-formula-trial-input-${field.name}`"
                        @input="onTrialInput(field.name, $event)"
                      />
                    </label>
                  </div>
                  <p v-else class="lc-formula-hint">公式未引用字段，直接显示计算结果。</p>
                  <div class="lc-formula-trial-result" data-testid="lc-formula-trial-result">
                    结果 = {{ trialResultText }}
                  </div>
                </template>
              </div>
            </div>
          </template>

          <template v-else>
            <div class="lc-formula-wizard" data-testid="lc-formula-wizard">
              <p class="lc-formula-hint">适合「满足条件返回 A，否则返回 B」的场景；生成标准 IF(...) 公式。</p>
              <div class="lc-formula-wizard-block">
                <div class="lc-formula-wizard-head">
                  <span class="lc-formula-wizard-label">① 条件（本字段以外的主表单字段或常量）</span>
                  <div class="lc-formula-wizard-actions">
                    <select
                      v-model="wizard.join"
                      class="lc-formula-select"
                      aria-label="多条件组合方式"
                      data-testid="lc-formula-wizard-join"
                    >
                      <option v-for="option in WIZARD_JOIN_OPTIONS" :key="option.value" :value="option.value">
                        {{ option.label }}
                      </option>
                    </select>
                    <el-button size="small" data-testid="lc-formula-wizard-add-condition" @click="addWizardCondition">
                      + 条件
                    </el-button>
                  </div>
                </div>
                <div
                  v-for="(condition, index) in wizard.conditions"
                  :key="index"
                  class="lc-formula-wizard-row"
                  data-testid="lc-formula-wizard-condition"
                >
                  <input
                    v-model="condition.left"
                    type="text"
                    class="lc-formula-text lc-formula-wizard-left"
                    placeholder="字段或值"
                    aria-label="左值"
                    data-testid="lc-formula-wizard-left"
                  />
                  <select
                    v-model="condition.op"
                    class="lc-formula-select lc-formula-wizard-op"
                    aria-label="条件运算符"
                    data-testid="lc-formula-wizard-op"
                  >
                    <option v-for="option in WIZARD_OPERATOR_OPTIONS" :key="option.value" :value="option.value">
                      {{ option.label }}
                    </option>
                  </select>
                  <input
                    v-if="!isUnaryWizardOperator(condition.op)"
                    v-model="condition.right"
                    type="text"
                    class="lc-formula-text lc-formula-wizard-right"
                    placeholder="比较值"
                    aria-label="右值"
                    data-testid="lc-formula-wizard-right"
                  />
                  <el-button
                    v-if="wizard.conditions.length > 1"
                    size="small"
                    link
                    type="danger"
                    data-testid="lc-formula-wizard-remove"
                    @click="removeWizardCondition(index)"
                  >
                    移除
                  </el-button>
                </div>
              </div>

              <div class="lc-formula-wizard-block">
                <label class="lc-formula-wizard-label" for="lc-formula-wizard-then">
                  ② 满足条件时返回（可填数值或字段表达式）
                </label>
                <input
                  id="lc-formula-wizard-then"
                  v-model="wizard.thenExpr"
                  type="text"
                  class="lc-formula-text lc-formula-wizard-expr"
                  placeholder="如 amount * 0.9"
                  data-testid="lc-formula-wizard-then"
                />
              </div>
              <div class="lc-formula-wizard-block">
                <label class="lc-formula-wizard-label" for="lc-formula-wizard-else">③ 不满足条件时返回</label>
                <input
                  id="lc-formula-wizard-else"
                  v-model="wizard.elseExpr"
                  type="text"
                  class="lc-formula-text lc-formula-wizard-expr"
                  placeholder="如 amount"
                  data-testid="lc-formula-wizard-else"
                />
              </div>

              <div class="lc-formula-preview">
                <div class="lc-formula-preview-label">生成的公式预览</div>
                <pre class="lc-formula-preview-code" data-testid="lc-formula-wizard-preview">{{
                  wizardExpression
                }}</pre>
                <div
                  v-if="wizardAnalysis.blocking.length > 0"
                  class="lc-formula-alert is-error"
                  data-testid="lc-formula-wizard-status"
                >
                  {{ wizardErrorText }}
                </div>
                <div v-else class="lc-formula-alert is-ok" data-testid="lc-formula-wizard-status">
                  ✓ 语法与字段校验通过
                </div>
              </div>
              <div class="lc-formula-wizard-apply-row">
                <span class="lc-formula-hint">想切回表达式继续微调时点：</span>
                <el-button
                  size="small"
                  type="primary"
                  :disabled="wizardAnalysis.blocking.length > 0"
                  data-testid="lc-formula-wizard-apply"
                  @click="applyWizard"
                >
                  应用到公式
                </el-button>
              </div>
            </div>
          </template>
        </section>
      </div>
    </div>

    <template #footer>
      <div class="lc-formula-footer">
        <span class="lc-formula-footer-status" data-testid="lc-formula-footer-status">{{ footerStatus }}</span>
        <div class="lc-formula-footer-actions">
          <el-button size="small" data-testid="lc-formula-cancel" @click="handleCancel">取消</el-button>
          <el-button
            size="small"
            type="primary"
            :disabled="confirmDisabled"
            data-testid="lc-formula-confirm"
            @click="handleConfirm"
          >
            确定
          </el-button>
        </div>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.lc-formula-dialog :deep(.el-dialog__body) {
  padding-top: 8px;
  padding-bottom: 12px;
}

.lc-formula-dialog :deep(.el-dialog__footer) {
  padding-top: 10px;
}

.lc-formula {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.lc-formula-target {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.lc-formula-target-tag {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 8px;
  border: 1px solid var(--lc-brand-border);
  border-radius: var(--lc-radius-sm);
  background: var(--lc-brand-soft);
  color: var(--lc-brand);
  font-size: 12px;
  font-weight: 500;
}

.lc-formula-target-tag code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px;
}

.lc-formula-target-type {
  padding-left: 6px;
  border-left: 1px solid var(--lc-brand-border);
  color: var(--lc-text-3);
  font-size: 11px;
  font-weight: 400;
}

.lc-formula-hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--lc-text-muted);
}

.lc-formula-body {
  display: grid;
  grid-template-columns: 232px minmax(0, 1fr);
  gap: 14px;
}

@media (max-width: 820px) {
  .lc-formula-body {
    grid-template-columns: minmax(0, 1fr);
  }
}

.lc-formula-side {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
  max-height: 520px;
  padding: 10px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius);
  background: var(--lc-surface-sunken);
  overflow-y: auto;
}

.lc-formula-seg {
  display: inline-flex;
  align-self: flex-start;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius);
  background: var(--lc-surface-sunken);
}

.lc-formula-side .lc-formula-seg {
  display: flex;
  align-self: stretch;
}

.lc-formula-seg-btn {
  flex: 1;
  padding: 4px 12px;
  border: 1px solid transparent;
  border-radius: var(--lc-radius-sm);
  background: transparent;
  color: var(--lc-text-3);
  font-size: 12px;
  cursor: pointer;
  transition:
    background-color 0.18s ease-out,
    color 0.18s ease-out;
}

.lc-formula-seg-btn:hover {
  color: var(--lc-text);
}

.lc-formula-seg-btn.is-active {
  border-color: var(--lc-signal-ring);
  background: var(--lc-surface-raised);
  color: var(--lc-signal-text);
  font-weight: 600;
}

.lc-formula-seg-btn:focus-visible,
.lc-formula-op:focus-visible,
.lc-formula-field-item:focus-visible,
.lc-formula-fn-item:focus-visible,
.lc-formula-trial-toggle:focus-visible {
  outline: 2px solid var(--lc-signal);
  outline-offset: 2px;
}

.lc-formula-text {
  width: 100%;
  box-sizing: border-box;
  padding: 6px 8px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-sm);
  background: var(--lc-surface);
  color: var(--lc-text);
  font-size: 12px;
  line-height: 1.5;
}

.lc-formula-text::placeholder {
  color: var(--lc-text-faint);
}

.lc-formula-text:focus {
  outline: none;
  border-color: var(--lc-signal);
  box-shadow: 0 0 0 2px var(--lc-signal-ring);
}

.lc-formula-select {
  height: 28px;
  box-sizing: border-box;
  padding: 0 6px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-sm);
  background: var(--lc-surface);
  color: var(--lc-text);
  font-size: 12px;
}

.lc-formula-select:focus-visible {
  outline: 2px solid var(--lc-signal);
  outline-offset: 2px;
}

.lc-formula-list {
  display: flex;
  flex-direction: column;
}

.lc-formula-field-item,
.lc-formula-fn-item {
  display: flex;
  flex-direction: column;
  gap: 3px;
  width: 100%;
  margin-top: 6px;
  padding: 6px 8px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-sm);
  background: var(--lc-surface);
  color: var(--lc-text);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.18s ease-out;
}

.lc-formula-field-item {
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 12px;
}

.lc-formula-field-item:hover,
.lc-formula-fn-item:hover {
  border-color: var(--lc-signal);
}

.lc-formula-field-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.lc-formula-field-meta {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 4px;
}

.lc-formula-field-name {
  color: var(--lc-text-muted);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
}

.lc-formula-type-tag {
  padding: 1px 5px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-sm);
  background: var(--lc-surface-raised);
  color: var(--lc-text-3);
  font-size: 10.5px;
  white-space: nowrap;
}

.lc-formula-group-title {
  margin-top: 10px;
  font-size: 12px;
  font-weight: 600;
  color: var(--lc-text-2);
}

.lc-formula-fn-signature {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  color: var(--lc-code-keyword);
}

.lc-formula-fn-desc {
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--lc-text-muted);
}

.lc-formula-empty {
  margin: 10px 0 0;
  font-size: 12px;
  color: var(--lc-text-muted);
}

.lc-formula-side-note {
  margin: 10px 0 0;
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--lc-text-muted);
}

.lc-formula-main {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.lc-formula-op-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.lc-formula-op {
  min-width: 28px;
  padding: 2px 8px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-sm);
  background: var(--lc-surface);
  color: var(--lc-text);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  cursor: pointer;
  transition: border-color 0.18s ease-out;
}

.lc-formula-op:hover {
  border-color: var(--lc-signal);
}

.lc-formula-editor {
  position: relative;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-sm);
  background: var(--lc-surface-sunken);
}

.lc-formula-editor:focus-within {
  border-color: var(--lc-signal);
  box-shadow: 0 0 0 2px var(--lc-signal-ring);
}

.lc-formula-highlight,
.lc-formula-input {
  box-sizing: border-box;
  width: 100%;
  min-height: 96px;
  margin: 0;
  padding: 8px 10px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 13px;
  line-height: 1.6;
  letter-spacing: normal;
  white-space: pre-wrap;
  overflow-wrap: break-word;
  word-break: break-word;
  tab-size: 2;
}

.lc-formula-highlight {
  color: var(--lc-text-2);
  pointer-events: none;
  overflow: hidden;
}

.lc-formula-input {
  position: absolute;
  inset: 0;
  resize: none;
  border: none;
  outline: none;
  background: transparent;
  color: transparent;
  caret-color: var(--lc-text);
  overflow: auto;
}

.lc-formula-input::placeholder {
  color: var(--lc-text-faint);
  opacity: 1;
}

.tok-fn {
  color: var(--lc-code-keyword);
  font-weight: 600;
}

.tok-field {
  color: var(--lc-code-number);
  font-weight: 600;
}

.tok-bad {
  color: var(--lc-danger);
  font-weight: 600;
  text-decoration: underline wavy;
}

.tok-num,
.tok-str {
  color: var(--lc-code-string);
}

.tok-op {
  color: var(--lc-text-3);
}

.lc-formula-legend {
  margin: 0;
  font-size: 11.5px;
  color: var(--lc-text-muted);
}

.lc-formula-alert {
  padding: 7px 10px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-sm);
  background: var(--lc-surface-raised);
  font-size: 12px;
  line-height: 1.6;
}

.lc-formula-alert.is-error {
  border-color: var(--lc-danger-border);
  background: var(--lc-danger-bg);
  color: var(--lc-danger-text);
}

.lc-formula-alert.is-warn {
  border-color: var(--lc-signal-ring);
  background: var(--lc-signal-soft);
  color: var(--lc-signal-text);
}

.lc-formula-alert.is-ok {
  border-color: var(--lc-success-border);
  background: var(--lc-success-soft);
  color: var(--lc-success-text);
}

.lc-formula-alert.is-info {
  color: var(--lc-text-2);
}

.lc-formula-trial {
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius);
  background: var(--lc-surface-sunken);
}

.lc-formula-trial-toggle {
  width: 100%;
  padding: 8px 10px;
  border: none;
  border-radius: var(--lc-radius);
  background: transparent;
  color: var(--lc-text-2);
  font-size: 12px;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
}

.lc-formula-trial-toggle:hover {
  color: var(--lc-text);
}

.lc-formula-trial-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 0 10px 10px;
}

.lc-formula-trial-inputs {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.lc-formula-trial-field {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.lc-formula-trial-name {
  font-size: 12px;
  color: var(--lc-text-2);
}

.lc-formula-trial-name code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  color: var(--lc-text-muted);
}

.lc-formula-trial-input {
  width: 88px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.lc-formula-trial-result {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--lc-signal-text);
}

.lc-formula-wizard {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.lc-formula-wizard-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius);
  background: var(--lc-surface-sunken);
}

.lc-formula-wizard-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.lc-formula-wizard-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--lc-text-2);
}

.lc-formula-wizard-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.lc-formula-wizard-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.lc-formula-wizard-left {
  width: 140px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.lc-formula-wizard-op {
  width: 124px;
  flex: none;
}

.lc-formula-wizard-right {
  width: 140px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.lc-formula-wizard-expr {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.lc-formula-preview {
  padding: 10px 12px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius);
  background: var(--lc-surface-sunken);
}

.lc-formula-preview-label {
  margin-bottom: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--lc-text-2);
}

.lc-formula-preview-code {
  margin: 0 0 6px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-all;
  color: var(--lc-text);
}

.lc-formula-wizard-apply-row {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

.lc-formula-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.lc-formula-footer-status {
  font-size: 12px;
  color: var(--lc-text-muted);
}

.lc-formula-footer-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

@media (prefers-reduced-motion: reduce) {
  .lc-formula-seg-btn,
  .lc-formula-field-item,
  .lc-formula-fn-item,
  .lc-formula-op {
    transition: none;
  }
}
</style>
