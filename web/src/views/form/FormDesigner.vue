<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, provide, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import type { FormPayload } from '@/api/forms';
import { createForm, fetchFormOptions, updateForm } from '@/api/forms';
import { fetchFormFlowBindings, updateFormFlowBindings } from '@/api/flows';
import { fetchButtonDefinitions } from '@/api/buttons';
import { ApiError } from '@/api/http';
import { useDesktopStore } from '@/stores/desktop';
import type {
  ButtonItem,
  FlowBindingItem,
  FlowDesignerContext,
  FormButtonConfig,
  FormFieldType,
  FormItem,
  FormRuleNode,
  FormRuleOption,
} from '@/types/api';
import { FIELD_TYPE_LABELS, buildDesignerRules } from './form-schema';
import {
  DESIGNER_ALLOW_DRAG,
  DESIGNER_BASE_RULE,
  DESIGNER_COMPONENT_RULE,
  DESIGNER_HIDDEN_ITEM_CONFIG,
  DESIGNER_LOCALE,
  DESIGNER_MENU,
  DESIGNER_UPDATE_DEFAULT_RULE,
  FcDesigner,
  setRelationFormOptions,
} from './designer-rules';
import {
  eventScriptToFnX,
  extractEventFunctionBody,
  fnXToEventScript,
  legacyScriptToEventScript,
  validateEventScriptSyntax,
} from '@/components/event-config';
import FormConfigPanel from './FormConfigPanel.vue';
import LcButtonConfig from './LcButtonConfig.vue';
import LcComponentExt from './LcComponentExt.vue';
import LcSubFieldsConfig from './LcSubFieldsConfig.vue';
import WangEditorField from './WangEditorField.vue';
import { analyzeFormulaFields, collectFormulaBaseline, collectFormulaFieldsFromRules } from '@/utils/formula';
import { hasControlComparisonValue, type LinkageGuardState } from './field-control';

/**
 * 表单设计器（#58 原生重做）：直接启用 @form-create/designer 完整原生界面。
 * - 左侧模块栏保留组件/JSON，关闭 AI、多语言、设备与录入数据；组件栏 = 官方 40 项 + LingCraft 自定义组件；
 * - 顶部原生工具栏：保存（emit save）/ 预览（原生 ViewForm 预览弹窗）/ 清空 / 撤销重做；
 * - 右侧「组件 / 表单」双页签：原生属性/校验/样式/事件（原生联动编辑关闭，改由 LingCraft 扩展可视化 + JSON 配置）+ LingCraft 扩展（LcComponentExt）；
 *   表单配置 = 原生基础 option + 内嵌 LingCraft 表单级配置（FormConfigPanel：草稿/流程/按钮事件/字段演进）；
 * - 保存按 T13 契约提交 { rule, option }，并同步既有字段 draftEnabled / buttons / settings。
 */
FcDesigner.component('lcFormConfig', FormConfigPanel);
FcDesigner.component('lcComponentExt', LcComponentExt);
FcDesigner.component('lcButtonConfig', LcButtonConfig);
FcDesigner.component('lcSubFieldsConfig', LcSubFieldsConfig);
// 设计态 fcEditor 与运行时共用同一 wangEditor v4 组件（工具栏/上传/白名单一致，ADR-0031）
FcDesigner.component('FcEditor', WangEditorField);

interface DesignerInstance {
  getRule: () => FormRuleNode[];
  getOption: () => FormRuleOption;
  setRule?: (rules: FormRuleNode[] | string) => void;
  setOption?: (option: FormRuleOption) => void;
}

interface EvolutionRow {
  name: string;
  label: string;
  originalType: FormFieldType;
  type: FormFieldType;
}

interface LcFormConfigContext {
  draftEnabled: boolean;
  submitButtonVisible: boolean;
  submitButtonText: string;
  resetButtonVisible: boolean;
  resetButtonText: string;
  /** 表单事件脚本（函数源码 `function onSubmit($inject){...}`，共享事件配置弹窗编辑） */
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

const props = defineProps<{
  form: FormItem | null;
  /** 所属窗口的菜单 id（从表单设计器跳转新建流程子标签时使用） */
  windowMenuId?: number;
}>();

const emit = defineEmits<{
  (e: 'saved', form: FormItem): void;
  (e: 'cancel'): void;
}>();

const designerRef = ref<DesignerInstance | null>(null);
const name = ref(props.form?.name ?? '');
const tableName = ref(props.form?.tableName ?? '');
const saving = ref(false);
const errorMessage = ref('');
const isEdit = Boolean(props.form);
const desktop = useDesktopStore();

// ---------------- 表单事件脚本：settings.events（完整函数源码 / v2 脚本体）/ option.onSubmit（$FNX:）↔ 事件函数源码 ----------------
function initialFormEvent(eventName: 'onSubmit' | 'onReset'): string {
  const fromOption = props.form?.option?.[eventName];
  if (typeof fromOption === 'string' && fromOption.trim() !== '') {
    return fnXToEventScript(fromOption, eventName);
  }
  const stored = props.form?.settings?.events?.[eventName];
  if (typeof stored === 'string' && stored.trim() !== '') {
    return extractEventFunctionBody(stored, eventName) !== null
      ? fnXToEventScript(stored, eventName)
      : legacyScriptToEventScript(stored, eventName);
  }
  return '';
}

// ---------------- 字段演进可转换类型（与原生设计器组件一致的基础字段类型） ----------------
const EVOLUTION_FIELD_TYPES: FormFieldType[] = [
  'input',
  'textarea',
  'password',
  'number',
  'rate',
  'slider',
  'colorPicker',
  'date',
  'datetime',
  'dateRange',
  'time',
  'timeRange',
  'radio',
  'checkbox',
  'select',
  'multiSelect',
  'cascader',
  'upload',
  'transfer',
  'tree',
  'treeSelect',
  'richText',
  'signaturePad',
  'switch',
];

const typeOptions = EVOLUTION_FIELD_TYPES.map((type) => ({
  value: type,
  label: FIELD_TYPE_LABELS[type],
}));

const evolutionRows = ref<EvolutionRow[]>(
  props.form
    ? props.form.fields.map((field) => ({
        name: field.name,
        label: field.label,
        originalType: field.type,
        type: field.type,
      }))
    : [],
);

// ---------------- LingCraft 表单级配置上下文（注入给原生「表单配置」页签内的 FormConfigPanel） ----------------
const DEFAULT_BUTTON_CODES = ['action:submit', 'action:save', 'action:saveDraft'];

/** 生成表单内唯一的内联自定义按钮键（custom1、custom2…） */
function nextCustomButtonKey(): string {
  const used = new Set(
    formConfig.buttonConfigs.map((config) => config.key).filter((value): value is string => Boolean(value)),
  );
  let index = 1;
  while (used.has(`custom${index}`)) {
    index += 1;
  }
  return `custom${index}`;
}

function addCustomButton(): void {
  formConfig.buttonConfigs.push({
    action: null,
    buttonId: 0,
    key: nextCustomButtonKey(),
    label: '自定义按钮',
    icon: '',
    visible: true,
    sort: (formConfig.buttonConfigs.length + 1) * 10,
    position: 'formFooter',
    buttonStyle: 'default',
    events: {},
  });
}

function removeButtonConfig(index: number): void {
  formConfig.buttonConfigs.splice(index, 1);
}

function moveButtonConfig(index: number, delta: number): void {
  const target = index + delta;
  if (target < 0 || target >= formConfig.buttonConfigs.length) {
    return;
  }
  const list = [...formConfig.buttonConfigs];
  [list[index], list[target]] = [list[target], list[index]];
  formConfig.buttonConfigs = list;
}

function initializeButtonConfigs(buttons: ButtonItem[]): void {
  if (props.form) {
    formConfig.buttonConfigs = [...props.form.buttons]
      .sort((a, b) => a.sort - b.sort)
      .map((config) => ({
        ...config,
        events: config.key ? { ...(config.events ?? {}) } : config.events,
      }));
    return;
  }
  const defaults: FormButtonConfig[] = [];
  let sort = 10;
  for (const code of DEFAULT_BUTTON_CODES) {
    const definition = buttons.find((button) => button.code === code);
    if (definition) {
      defaults.push({ buttonId: definition.id, label: '', icon: '', visible: true, sort });
      sort += 10;
    }
  }
  formConfig.buttonConfigs = defaults;
}

/** 保存时的按钮配置：排序按当前行顺序归一（10、20…）；内联自定义按钮随表单保存（不进按钮目录） */
function buildButtonPayload(): FormButtonConfig[] {
  return formConfig.buttonConfigs.map((config, index) => {
    const sort = (index + 1) * 10;
    if (config.key) {
      return {
        action: null,
        buttonId: 0,
        key: config.key,
        label: config.label.trim(),
        icon: config.icon.trim(),
        visible: config.visible !== false,
        sort,
        position: config.position ?? 'formFooter',
        buttonStyle: config.buttonStyle ?? 'default',
        events: { ...(config.events ?? {}) },
      };
    }
    return {
      buttonId: config.buttonId,
      label: config.label.trim(),
      icon: config.icon.trim(),
      visible: config.visible !== false,
      sort,
    };
  });
}

async function loadFlowBindings(): Promise<void> {
  if (!props.form) {
    return;
  }
  formConfig.bindingError = '';
  try {
    formConfig.bindingFlows = await fetchFormFlowBindings(props.form.id);
  } catch (error) {
    formConfig.bindingFlows = [];
    formConfig.bindingError = error instanceof ApiError || error instanceof Error ? error.message : '流程列表加载失败';
  }
}

async function toggleFlowBinding(flow: FlowBindingItem, checked: boolean): Promise<void> {
  if (!props.form || formConfig.bindingSaving) {
    return;
  }
  const ids = new Set(formConfig.bindingFlows.filter((item) => item.formId === props.form!.id).map((item) => item.id));
  if (checked) {
    ids.add(flow.id);
  } else {
    ids.delete(flow.id);
  }
  formConfig.bindingSaving = true;
  formConfig.bindingError = '';
  try {
    formConfig.bindingFlows = await updateFormFlowBindings(props.form.id, [...ids]);
  } catch (error) {
    formConfig.bindingError = error instanceof ApiError || error instanceof Error ? error.message : '绑定流程保存失败';
  } finally {
    formConfig.bindingSaving = false;
  }
}

/** 跳转新建流程：以当前表单为上下文打开流程设计器子标签（formId 预置，保存即自动绑定本表单） */
function openCreateFlow(): void {
  if (!props.form || !props.windowMenuId) {
    return;
  }
  const context: FlowDesignerContext = { formId: props.form.id, formName: props.form.name };
  desktop.openDesignerTab(props.windowMenuId, 'flow-designer', { data: context });
}

const formConfig = reactive<LcFormConfigContext>({
  // 新建表单默认开启草稿；编辑既有表单保持原值
  draftEnabled: props.form ? props.form.draftEnabled === true : true,
  submitButtonVisible: props.form?.settings?.submitButton?.visible ?? true,
  submitButtonText: props.form?.settings?.submitButton?.text ?? '',
  resetButtonVisible: props.form?.settings?.resetButton?.visible ?? true,
  resetButtonText: props.form?.settings?.resetButton?.text ?? '',
  formEvents: {
    onSubmit: initialFormEvent('onSubmit'),
    onReset: initialFormEvent('onReset'),
  },
  isEdit,
  hasForm: isEdit,
  formId: props.form?.id ?? null,
  get evolutionRows() {
    return evolutionRows.value;
  },
  typeOptions,
  buttonCatalog: [],
  buttonConfigs: [],
  addCustomButton,
  removeButtonConfig,
  moveButtonConfig,
  bindingFlows: [],
  bindingError: '',
  bindingSaving: false,
  toggleFlowBinding,
  openCreateFlow,
});

provide('lcFormConfig', formConfig);

// 既有已保存定义中的计算公式基线（旧公式豁免）：供 LcComponentExt 区分未修改的旧公式与新增/修改公式
const savedFormulaBaselineRules: unknown =
  props.form && Array.isArray(props.form.rule) && props.form.rule.length > 0
    ? props.form.rule
    : (props.form?.fields ?? []).map((field) => ({
        type: 'input',
        field: field.name,
        title: field.label,
        props: { lcComputed: field.computed },
      }));
provide('lcFormulaBaseline', ref(collectFormulaBaseline(savedFormulaBaselineRules)));

/** 联动编辑器写回状态：由 LcComponentExt 实时同步，供保存前拦截未写回/缺比较值并定位 */
const linkageGuard = reactive<LinkageGuardState>({ jsonDirty: false, jsonField: '', issues: [], focus: null });
provide('lcLinkageGuard', linkageGuard);
provide('lcLinkageNotice', (message: string) => {
  errorMessage.value = message;
});

let unsubscribeTabSaved: (() => void) | null = null;

// ---------------- 原生设计器配置 ----------------
const designerConfig = {
  showMenuBar: true,
  showJsonPreview: true,
  showAi: false,
  showLanguage: false,
  showDevice: false,
  showInputData: false,
  showSaveBtn: true,
  showPreviewBtn: true,
  showPreviewForm: true,
  showPreviewComponent: false,
  showPreviewHtml: false,
  showPreviewSql: false,
  showConfig: true,
  showBaseForm: true,
  showPropsForm: true,
  showValidateForm: true,
  showStyleForm: true,
  showEventForm: true,
  // 原生组件联动结构化编辑器关闭（票 110）：联动改在「LingCraft 扩展 › 组件联动」可视化 + JSON 编辑
  showControl: false,
  showCustomProps: true,
  showFormConfig: true,
  showComponentName: false,
  validateOnlyRequired: false,
  // 关闭上游「失焦才写回」：属性面板新增键在输入时即时写入 activeRule，无需失焦即可保存（票 139 / ADR-0029）
  updateConfigOnBlur: false,
  autoActive: true,
  exitConfirm: false,
  fieldReadonly: false,
  baseRule: DESIGNER_BASE_RULE,
  updateDefaultRule: DESIGNER_UPDATE_DEFAULT_RULE,
  componentRule: DESIGNER_COMPONENT_RULE,
  hiddenItemConfig: DESIGNER_HIDDEN_ITEM_CONFIG,
  allowDrag: DESIGNER_ALLOW_DRAG,
  // 表单配置页签：原生基础 option（标签/尺寸/校验提示） + LingCraft 表单级配置（草稿/合并提交/流程/按钮事件/字段演进）
  formRule: {
    rule: ({ t }: { t: (name: string) => string }) => [
      {
        type: 'radio',
        field: 'labelPosition',
        title: t('form.labelPosition'),
        options: [
          { label: t('props.top'), value: 'top' },
          { label: t('props.left'), value: 'left' },
          { label: t('props.right'), value: 'right' },
        ],
      },
      {
        type: 'radio',
        field: 'size',
        title: t('form.size'),
        options: [
          { label: t('props.large'), value: 'large' },
          { label: t('props.default'), value: 'default' },
          { label: t('props.small'), value: 'small' },
        ],
      },
      {
        type: 'SizeInput',
        field: 'labelWidth',
        title: t('form.labelWidth'),
        props: { unit: ['auto', 'px', '%'] },
      },
      { type: 'switch', field: 'hideRequiredAsterisk', title: t('form.hideRequiredAsterisk') },
      { type: 'switch', field: 'showMessage', title: t('form.showMessage') },
      { type: 'switch', field: 'inlineMessage', title: t('form.inlineMessage') },
      { type: 'lcFormConfig' },
    ],
  },
};

// ---------------- 打开旧表单：rule / option 回填 ----------------
function normalizeWidthForDesigner(width: unknown): string {
  const text = typeof width === 'string' ? width.trim() : '';
  if (!text) return 'auto';
  return text === 'auto' || /^\d+(px|%)?$/.test(text) ? text : 'auto';
}

function initialRules(): FormRuleNode[] {
  const form = props.form;
  if (!form) return [];
  if (Array.isArray(form.rule) && form.rule.length > 0) {
    return form.rule as FormRuleNode[];
  }
  // 兜底：旧接口无 rule 时由前端转换（#57 起服务端响应均携带转换后的 rule）
  return buildDesignerRules({ fields: form.fields, layout: form.layout }) as FormRuleNode[];
}

function buildInitialOption(): FormRuleOption {
  const stored = (props.form?.option ?? {}) as FormRuleOption;
  const settings = props.form?.settings;
  const storedForm =
    stored.form && typeof stored.form === 'object' && !Array.isArray(stored.form)
      ? (stored.form as Record<string, unknown>)
      : {};
  const option: FormRuleOption = { ...stored };
  delete option.onSubmit;
  delete option.onReset;
  delete option.formData;
  option.form = {
    inline: false,
    showMessage: true,
    inlineMessage: false,
    labelPosition: settings?.labelPosition ?? 'top',
    size: settings?.size ?? 'default',
    labelWidth: normalizeWidthForDesigner(settings?.labelWidth),
    hideRequiredAsterisk: settings?.hideRequiredAsterisk === true,
    ...storedForm,
  };
  option.submitBtn = {
    show: settings?.submitButton?.visible ?? true,
    innerText: settings?.submitButton?.text || '提交',
  };
  option.resetBtn = {
    show: settings?.resetButton?.visible ?? true,
    innerText: settings?.resetButton?.text || '重置',
  };
  return option;
}

// ---------------- JSON 模块降级为只读导出（票 139 / ADR-0029） ----------------
// 不 fork 或覆盖上游 JsonPreview：在自有容器内将上游 CodeMirror 实例设为只读并插入提示，
// 保留上游「查看/导出」能力，禁用编辑以避免编辑内容被画布 deep watch 覆盖。
const JSON_READONLY_NOTICE = 'JSON 导入暂不可用，请使用可视化配置';
const designerCanvasRef = ref<HTMLElement | null>(null);
let jsonPreviewObserver: MutationObserver | null = null;

interface ReadOnlyCodeMirror {
  getOption: (key: string) => unknown;
  setOption: (key: string, value: unknown) => void;
}

function enforceJsonPreviewReadOnly(): void {
  const root = designerCanvasRef.value;
  if (!root) return;
  const preview = root.querySelector<HTMLElement>('._fc-json-preview');
  if (!preview) return;
  preview.querySelectorAll<HTMLElement & { CodeMirror?: ReadOnlyCodeMirror }>('.CodeMirror').forEach((wrapper) => {
    if (wrapper.CodeMirror?.getOption('readOnly') !== 'nocursor') {
      wrapper.CodeMirror?.setOption('readOnly', 'nocursor');
    }
  });
  if (!preview.querySelector('.lc-json-readonly-notice')) {
    const notice = document.createElement('div');
    notice.className = 'lc-json-readonly-notice';
    notice.setAttribute('data-testid', 'json-readonly-notice');
    notice.textContent = JSON_READONLY_NOTICE;
    const main = preview.querySelector<HTMLElement>(':scope > .el-main');
    if (main) {
      main.insertBefore(notice, main.firstChild);
    } else {
      preview.appendChild(notice);
    }
  }
}

onMounted(async () => {
  if (designerCanvasRef.value) {
    jsonPreviewObserver = new MutationObserver(() => enforceJsonPreviewReadOnly());
    jsonPreviewObserver.observe(designerCanvasRef.value, { childList: true, subtree: true });
    enforceJsonPreviewReadOnly();
  }
  await Promise.all([
    fetchFormOptions()
      .then((result) => setRelationFormOptions(result.forms))
      .catch(() => setRelationFormOptions([])),
    fetchButtonDefinitions()
      .then((buttons) => {
        formConfig.buttonCatalog = buttons;
        initializeButtonConfigs(buttons);
      })
      .catch(() => {
        formConfig.buttonCatalog = [];
      }),
  ]);
  if (props.form && props.windowMenuId) {
    // 新建流程子标签保存后刷新绑定流程列表
    unsubscribeTabSaved = desktop.onTabSaved(props.windowMenuId, (detail) => {
      if (detail.kind === 'flow-designer') {
        void loadFlowBindings();
      }
    });
  }
  void loadFlowBindings();
  await nextTick();
  designerRef.value?.setOption?.(buildInitialOption());
  designerRef.value?.setRule?.(initialRules());
});

onUnmounted(() => {
  jsonPreviewObserver?.disconnect();
  jsonPreviewObserver = null;
  unsubscribeTabSaved?.();
});

// ---------------- 保存前规则收敛：剥离设计器私有键 + 字段演进覆盖 ----------------
// 顶层白名单刻意不含 hidden/display（原生画布隐藏只影响预览，保存载荷不携带）；
// 唯一隐藏入口为「LingCraft 扩展 › 隐藏字段」（写入 props.lcHidden）。
const RULE_KEYS = new Set([
  'type',
  'field',
  'title',
  'info',
  'props',
  'options',
  'validate',
  '$required',
  'value',
  'style',
  'class',
  'id',
  'on',
  'control',
  'children',
  '_fc_drag_tag',
  'native',
  'wrap',
  'attrs',
  'slot',
]);

function sanitizeRuleNode(raw: unknown): FormRuleNode | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const node = raw as Record<string, unknown>;
  const out: FormRuleNode = {};
  for (const [key, value] of Object.entries(node)) {
    if (!RULE_KEYS.has(key) || value === undefined || value === null) continue;
    if (key === '$required') {
      if (value === true) out.$required = true;
      continue;
    }
    if (key === 'props' && value && typeof value === 'object' && !Array.isArray(value)) {
      const props = sanitizeRuleProps(value as Record<string, unknown>);
      if (Object.keys(props).length > 0) out.props = props;
    } else if (key === 'children' && Array.isArray(value)) {
      const children = value
        .map((child) => (typeof child === 'string' ? child : sanitizeRuleNode(child)))
        .map((child) => (child === undefined || child === '' ? undefined : child))
        .filter((child): child is FormRuleNode | string => child !== undefined);
      if (children.length > 0) out.children = children;
    } else if (key === 'on' && value && typeof value === 'object' && !Array.isArray(value)) {
      const entries = Object.entries(value as Record<string, unknown>).filter(
        ([, script]) =>
          (typeof script === 'string' && script.trim() !== '') || (Array.isArray(script) && script.length > 0),
      );
      if (entries.length > 0) out.on = Object.fromEntries(entries);
    } else {
      out[key] = value;
    }
  }
  return out;
}

function sanitizeRuleProps(props: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null) continue;
    if (key === 'rule' && Array.isArray(value)) {
      const rules = value
        .map((child) => sanitizeRuleNode(child))
        .filter((child): child is FormRuleNode => child !== undefined);
      out.rule = rules;
    } else if (key === 'columns' && Array.isArray(value)) {
      out.columns = value.map((column) => sanitizeTableColumn(column));
    } else {
      out[key] = value;
    }
  }
  return out;
}

function sanitizeTableColumn(raw: unknown): FormRuleNode {
  const column = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const out: FormRuleNode = {};
  if (typeof column.label === 'string' && column.label.trim() !== '') out.label = column.label.trim();
  if (column.required === true) out.required = true;
  if (column.hidden === true) out.hidden = true;
  if (typeof column.align === 'string' && column.align !== '') out.align = column.align;
  if (column.style && typeof column.style === 'object' && !Array.isArray(column.style)) {
    const style = Object.fromEntries(
      Object.entries(column.style as Record<string, unknown>).filter(
        ([, value]) => value !== undefined && value !== null && value !== '',
      ),
    );
    if (Object.keys(style).length > 0) out.style = style;
  }
  const rules = Array.isArray(column.rule)
    ? column.rule.map((child) => sanitizeRuleNode(child)).filter((child): child is FormRuleNode => child !== undefined)
    : [];
  out.rule = rules;
  return out;
}

function sanitizeDesignerRule(rawRules: unknown): FormRuleNode[] {
  if (!Array.isArray(rawRules)) {
    throw new Error('设计器数据读取失败，请稍后重试');
  }
  const rules: FormRuleNode[] = [];
  for (const raw of rawRules) {
    if (typeof raw === 'string') continue;
    const node = sanitizeRuleNode(raw);
    if (node) rules.push(node);
  }
  return rules;
}

function walkRuleNodes(nodes: unknown, visit: (node: FormRuleNode) => void): void {
  if (!Array.isArray(nodes)) return;
  for (const raw of nodes) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const node = raw as FormRuleNode;
    visit(node);
    if (Array.isArray(node.children)) walkRuleNodes(node.children, visit);
    const props = node.props;
    if (props && typeof props === 'object' && !Array.isArray(props)) {
      const record = props as Record<string, unknown>;
      if (Array.isArray(record.rule)) walkRuleNodes(record.rule, visit);
      if (Array.isArray(record.columns)) {
        for (const column of record.columns) {
          if (column && typeof column === 'object' && !Array.isArray(column)) {
            walkRuleNodes((column as Record<string, unknown>).rule, visit);
          }
        }
      }
    }
  }
}

function defaultFlatOptions(): Array<{ label: string; value: string }> {
  return [
    { label: '选项01', value: '1' },
    { label: '选项02', value: '2' },
    { label: '选项03', value: '3' },
  ];
}

interface FieldRuleTypeSpec {
  type: string;
  tag: string;
  props?: Record<string, unknown>;
  flatOptions?: boolean;
}

const FIELD_RULE_TYPE_SPECS: Partial<Record<FormFieldType, FieldRuleTypeSpec>> = {
  input: { type: 'input', tag: 'input' },
  textarea: { type: 'textarea', tag: 'textarea' },
  password: { type: 'input', tag: 'password', props: { type: 'password' } },
  number: { type: 'inputNumber', tag: 'inputNumber' },
  rate: { type: 'rate', tag: 'rate' },
  slider: { type: 'slider', tag: 'slider' },
  colorPicker: { type: 'colorPicker', tag: 'colorPicker' },
  date: {
    type: 'datePicker',
    tag: 'datePicker',
    props: { type: 'date', format: 'YYYY-MM-DD', valueFormat: 'YYYY-MM-DD' },
  },
  datetime: {
    type: 'datePicker',
    tag: 'datePicker',
    props: { type: 'datetime', format: 'YYYY-MM-DD HH:mm:ss', valueFormat: 'YYYY-MM-DD HH:mm:ss' },
  },
  dateRange: {
    type: 'datePicker',
    tag: 'dateRange',
    props: { type: 'daterange', format: 'YYYY-MM-DD', valueFormat: 'YYYY-MM-DD' },
  },
  time: { type: 'timePicker', tag: 'timePicker', props: { format: 'HH:mm:ss', valueFormat: 'HH:mm:ss' } },
  timeRange: {
    type: 'timePicker',
    tag: 'timeRange',
    props: { isRange: true, format: 'HH:mm:ss', valueFormat: 'HH:mm:ss' },
  },
  radio: { type: 'radio', tag: 'radio', flatOptions: true },
  checkbox: { type: 'checkbox', tag: 'checkbox', flatOptions: true },
  select: { type: 'select', tag: 'select', flatOptions: true },
  multiSelect: { type: 'select', tag: 'select', props: { multiple: true }, flatOptions: true },
  cascader: { type: 'cascader', tag: 'cascader' },
  upload: { type: 'upload', tag: 'upload', props: { action: '/api/files/upload', multiple: true } },
  transfer: {
    type: 'elTransfer',
    tag: 'elTransfer',
    props: {
      data: [
        { key: '1', label: '选项1' },
        { key: '2', label: '选项2' },
      ],
    },
  },
  tree: {
    type: 'tree',
    tag: 'tree',
    props: {
      nodeKey: 'value',
      props: { label: 'label' },
      showCheckbox: true,
      defaultExpandAll: true,
      data: [
        { value: '1', label: '选项1' },
        { value: '2', label: '选项2' },
      ],
    },
  },
  treeSelect: {
    type: 'elTreeSelect',
    tag: 'elTreeSelect',
    props: {
      nodeKey: 'value',
      props: { label: 'label' },
      showCheckbox: false,
      data: [
        { value: '1', label: '选项1' },
        { value: '2', label: '选项2' },
      ],
    },
  },
  richText: { type: 'fcEditor', tag: 'fcEditor' },
  signaturePad: { type: 'signaturePad', tag: 'signaturePad' },
  switch: { type: 'switch', tag: 'switch', props: { activeValue: true, inactiveValue: false } },
};

/** 字段演进「修改类型」：把画布规则节点改为目标类型的契约形态（保留 props.lcHidden 隐藏标记与安全公式） */
function convertFieldRuleType(node: FormRuleNode, target: FormFieldType, label: string): void {
  const spec = FIELD_RULE_TYPE_SPECS[target];
  if (!spec) {
    throw new Error(`字段「${label}」不支持修改为「${FIELD_TYPE_LABELS[target]}」`);
  }
  const oldProps =
    node.props && typeof node.props === 'object' && !Array.isArray(node.props)
      ? (node.props as Record<string, unknown>)
      : {};
  const nextProps: Record<string, unknown> = { ...(spec.props ?? {}) };
  if (typeof oldProps.placeholder === 'string' && oldProps.placeholder.trim() !== '') {
    nextProps.placeholder = oldProps.placeholder;
  }
  if (oldProps.lcHidden === true) nextProps.lcHidden = true;
  if (typeof oldProps.lcComputed === 'string' && oldProps.lcComputed !== '') {
    nextProps.lcComputed = oldProps.lcComputed;
  }
  node.type = spec.type;
  node._fc_drag_tag = spec.tag;
  if (Object.keys(nextProps).length > 0) node.props = nextProps;
  else delete node.props;
  if (spec.flatOptions) node.options = defaultFlatOptions();
  else delete node.options;
  delete node.value;
}

function applyEvolutionOverrides(rules: FormRuleNode[]): void {
  const rowsByName = new Map(evolutionRows.value.map((row) => [row.name, row]));
  walkRuleNodes(rules, (node) => {
    const field = typeof node.field === 'string' ? node.field : '';
    if (!field) return;
    const row = rowsByName.get(field);
    if (!row) return;
    if (row.type !== row.originalType) {
      // 改类型时保留 props.lcHidden（隐藏状态不丢失）；隐藏开关唯一入口为「LingCraft 扩展 › 隐藏字段」
      convertFieldRuleType(node, row.type, row.label);
    }
  });
}

// ---------------- 保存载荷：option / settings 同步 ----------------
function buildOptionPayload(rawOption: FormRuleOption): FormRuleOption {
  const option: FormRuleOption = { ...rawOption };
  delete option.onSubmit;
  delete option.onReset;
  delete option.formData;
  const submitText = formConfig.submitButtonText.trim();
  const resetText = formConfig.resetButtonText.trim();
  option.submitBtn = {
    show: formConfig.submitButtonVisible,
    innerText: submitText || '提交',
  };
  option.resetBtn = {
    show: formConfig.resetButtonVisible,
    innerText: resetText || '重置',
  };
  const submitScript = formConfig.formEvents.onSubmit.trim();
  const resetScript = formConfig.formEvents.onReset.trim();
  if (submitScript !== '') option.onSubmit = eventScriptToFnX(submitScript, 'onSubmit');
  if (resetScript !== '') option.onReset = eventScriptToFnX(resetScript, 'onReset');
  return option;
}

function pickLabelPosition(raw: unknown): 'top' | 'left' | 'right' {
  return raw === 'left' || raw === 'right' || raw === 'top' ? raw : 'top';
}

function pickFormSize(raw: unknown): 'small' | 'default' | 'large' {
  return raw === 'small' || raw === 'large' || raw === 'default' ? raw : 'default';
}

function pickLabelWidth(raw: unknown): string {
  const width = typeof raw === 'string' ? raw.trim() : '';
  if (!width) return '';
  if (width === 'auto') return 'auto';
  return /^\d+(px|%)?$/.test(width) ? width : '';
}

function buildSettingsPayload(option: FormRuleOption) {
  const optionForm =
    option.form && typeof option.form === 'object' && !Array.isArray(option.form)
      ? (option.form as Record<string, unknown>)
      : {};
  const events: Record<string, string> = {};
  for (const name of ['onSubmit', 'onReset'] as const) {
    const script = formConfig.formEvents[name].trim();
    if (script !== '') {
      events[name] = script;
    }
  }
  return {
    labelPosition: pickLabelPosition(optionForm.labelPosition),
    labelWidth: pickLabelWidth(optionForm.labelWidth),
    size: pickFormSize(optionForm.size),
    hideRequiredAsterisk: optionForm.hideRequiredAsterisk === true,
    submitButton: { visible: formConfig.submitButtonVisible, text: formConfig.submitButtonText.trim() },
    resetButton: { visible: formConfig.resetButtonVisible, text: formConfig.resetButtonText.trim() },
    // 始终提交 events（空对象时服务端删除已有事件），保证清空事件后双通道同步移除
    events,
  };
}

function handleCancel(): void {
  emit('cancel');
}

/** 修改字段类型前提示数据转换风险；取消返回 false */
async function confirmTypeChanges(): Promise<boolean> {
  const changed = evolutionRows.value.filter((row) => row.type !== row.originalType);
  if (changed.length === 0) {
    return true;
  }
  const detail = changed
    .map((row) => `${row.label}（${FIELD_TYPE_LABELS[row.originalType]} → ${FIELD_TYPE_LABELS[row.type]}）`)
    .join('、');
  try {
    await ElMessageBox.confirm(
      `以下字段类型将被修改：${detail}。修改字段类型存在数据转换风险：若已有数据无法转换为新类型，保存会失败，且原列类型与字段定义保持不变。是否继续保存？`,
      '修改字段类型确认',
      { type: 'warning', confirmButtonText: '继续保存', cancelButtonText: '取消' },
    );
    return true;
  } catch {
    return false;
  }
}

function onDesignerSave(): void {
  void handleSave();
}

/**
 * 计算公式保存前校验（与服务端口径一致）：引用字段必须存在、不能引用自身、不能形成循环引用；
 * 语法错误照常拦截；未修改的旧公式（与既有已保存定义中的公式一致）只警告不阻断保存。
 */
function validateDesignerFormulas(rules: FormRuleNode[]): string {
  const fields = collectFormulaFieldsFromRules(rules);
  if (!fields.some((field) => typeof field.computed === 'string' && field.computed.trim() !== '')) {
    return '';
  }
  const baseline = collectFormulaBaseline(savedFormulaBaselineRules);
  const skipReferenceCheck = new Set<string>();
  for (const field of fields) {
    const expression = typeof field.computed === 'string' ? field.computed.trim() : '';
    if (expression !== '' && baseline[field.name] === expression) {
      skipReferenceCheck.add(field.name);
    }
  }
  const issues = analyzeFormulaFields(fields, { skipReferenceCheck });
  if (issues.length === 0) {
    return '';
  }
  return `计算公式校验未通过：${issues.map((issue) => issue.message).join('；')}`;
}

/** 扫描整棵规则树中非判空条件缺少比较值的联动（保存前拦截，避免服务端「条件值不能为空」） */
function findFirstLinkageValueIssue(nodes: unknown): { field: string; index: number; message: string } | null {
  if (!Array.isArray(nodes)) return null;
  for (const raw of nodes) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const node = raw as Record<string, unknown>;
    const field = typeof node.field === 'string' ? node.field.trim() : '';
    if (field && Array.isArray(node.control)) {
      for (let index = 0; index < node.control.length; index += 1) {
        const entry = node.control[index];
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
        const item = entry as Record<string, unknown>;
        if (typeof item.handle === 'string' && item.handle.trim() !== '') continue;
        const condition = typeof item.condition === 'string' ? item.condition : '==';
        if (!hasControlComparisonValue(condition, item.value)) {
          const title =
            typeof node.title === 'string'
              ? node.title.trim()
              : typeof (node.title as Record<string, unknown> | undefined)?.['zh-cn'] === 'string'
                ? String((node.title as Record<string, unknown>)['zh-cn']).trim()
                : '';
          return {
            field,
            index,
            message: `字段「${title || field}」第 ${index + 1} 条联动条件缺少比较值`,
          };
        }
      }
    }
    const props =
      node.props && typeof node.props === 'object' && !Array.isArray(node.props)
        ? (node.props as Record<string, unknown>)
        : {};
    if (Array.isArray(node.children)) {
      const nested = findFirstLinkageValueIssue(node.children);
      if (nested) return nested;
    }
    if (Array.isArray(props.rule)) {
      const nested = findFirstLinkageValueIssue(props.rule);
      if (nested) return nested;
    }
    if (Array.isArray(props.columns)) {
      for (const column of props.columns) {
        if (!column || typeof column !== 'object' || Array.isArray(column)) continue;
        const nested = findFirstLinkageValueIssue((column as Record<string, unknown>).rule);
        if (nested) return nested;
      }
    }
  }
  return null;
}

function focusDesignerField(field: string, index?: number): void {
  const setupState = (designerRef.value as unknown as { setupState?: { triggerActive?: (name: string) => void } })
    ?.setupState;
  setupState?.triggerActive?.(field);
  void nextTick(() => void nextTick(() => linkageGuard.focus?.(index)));
}

async function handleSave(): Promise<void> {
  if (saving.value) return;
  errorMessage.value = '';
  const formName = name.value.trim();
  if (!formName) {
    errorMessage.value = '请输入表单名称';
    return;
  }
  let rule: FormRuleNode[];
  let option: FormRuleOption;
  try {
    rule = sanitizeDesignerRule(designerRef.value?.getRule?.());
    option = buildOptionPayload((designerRef.value?.getOption?.() ?? {}) as FormRuleOption);
    applyEvolutionOverrides(rule);
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '表单设计数据不合法';
    return;
  }
  const formulaError = validateDesignerFormulas(rule);
  if (formulaError) {
    errorMessage.value = formulaError;
    return;
  }
  for (const name of ['onSubmit', 'onReset'] as const) {
    const invalid = validateEventScriptSyntax(formConfig.formEvents[name].trim(), name);
    if (invalid) {
      errorMessage.value = `${name === 'onSubmit' ? '提交后事件（onSubmit）' : '重置后事件（onReset）'}：${invalid}`;
      return;
    }
  }
  if (linkageGuard.jsonDirty) {
    errorMessage.value = `字段「${linkageGuard.jsonField}」的联动 JSON 尚未写回规则，请先点击「校验并写回」`;
    focusDesignerField(linkageGuard.jsonField);
    return;
  }
  const linkageIssue = findFirstLinkageValueIssue(rule);
  if (linkageIssue) {
    errorMessage.value = `${linkageIssue.message}；请填写比较值后再保存`;
    focusDesignerField(linkageIssue.field, linkageIssue.index);
    return;
  }
  if (props.form && !(await confirmTypeChanges())) {
    return;
  }
  const settings = buildSettingsPayload(option);
  saving.value = true;
  try {
    let saved: FormItem;
    if (props.form) {
      saved = await updateForm(props.form.id, {
        name: formName,
        rule,
        option,
        draftEnabled: formConfig.draftEnabled,
        buttons: buildButtonPayload(),
        settings,
      });
      ElMessage.success('表单已保存');
    } else {
      const payload: FormPayload = {
        name: formName,
        rule,
        option,
        draftEnabled: formConfig.draftEnabled,
        buttons: buildButtonPayload(),
        settings,
      };
      const customTableName = tableName.value.trim();
      if (customTableName) {
        payload.tableName = customTableName;
      }
      saved = await createForm(payload);
      ElMessage.success('表单已保存，业务表已创建');
    }
    emit('saved', saved);
  } catch (error) {
    errorMessage.value = error instanceof ApiError || error instanceof Error ? error.message : '保存失败，请稍后重试';
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div class="form-designer" data-testid="form-designer">
    <header class="designer-header">
      <el-button size="small" data-testid="designer-back" @click="handleCancel">返回列表</el-button>
      <el-input
        v-model="name"
        size="small"
        class="designer-name"
        placeholder="表单名称"
        maxlength="64"
        data-testid="designer-form-name"
      />
      <el-input
        v-model="tableName"
        size="small"
        class="designer-table"
        :disabled="isEdit"
        :placeholder="isEdit ? '表名不可修改' : '表名（默认 lc_form_<id>，可选）'"
        maxlength="64"
        data-testid="designer-table-name"
      />
      <span class="designer-tip">
        {{
          isEdit
            ? '拖入组件即新增字段；右侧「表单配置 › 字段演进」可改已保存字段类型（保存前提示风险），隐藏字段用组件「LingCraft 扩展 › 隐藏字段」；工具栏原生保存/预览'
            : '拖入官方组件或 LingCraft 业务组件；表单级配置见右侧「表单配置」页签；工具栏原生保存/预览'
        }}
      </span>
    </header>

    <el-alert
      v-if="errorMessage"
      :title="errorMessage"
      type="error"
      :closable="false"
      show-icon
      class="designer-error"
      data-testid="designer-error"
    />

    <div ref="designerCanvasRef" class="designer-canvas">
      <FcDesigner
        ref="designerRef"
        :menu="DESIGNER_MENU"
        :config="designerConfig"
        :locale="DESIGNER_LOCALE"
        height="100%"
        @save="onDesignerSave"
      />
    </div>
  </div>
</template>

<style scoped>
.form-designer {
  display: flex;
  flex-direction: column;
  gap: 8px;
  height: 100%;
  min-height: 520px;
  padding: 10px 12px 12px;
  box-sizing: border-box;
  user-select: text;
}

.designer-header {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}

.designer-name {
  width: 170px;
}

.designer-table {
  width: 220px;
}

.designer-tip {
  flex: 1;
  min-width: 120px;
  font-size: 12px;
  color: var(--lc-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.designer-error {
  flex: none;
}

.designer-canvas {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  border-radius: var(--lc-radius-lg);
  background: var(--lc-surface);
  border: 1px solid var(--lc-border);
}

.designer-canvas :deep(._fc-designer) {
  min-height: 480px;
}

/* 原生「属性」面板顶部自带的「隐藏」开关只影响画布预览、保存时会被白名单剔除；
   隐藏配置入口收敛为唯一一处「LingCraft 扩展 › 隐藏字段」（写入 props.lcHidden），在设计器层移除该原生开关 */
.designer-canvas :deep(._fc-r-tab-props > ._fd-config-item) {
  display: none;
}

/* JSON 模块只读提示与编辑区布局（不覆盖上游组件实现） */
.designer-canvas :deep(._fc-json-preview) {
  flex-direction: column;
}

.designer-canvas :deep(._fc-json-preview > .el-main) {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.designer-canvas :deep(.lc-json-readonly-notice) {
  flex: none;
  margin-bottom: 6px;
  padding: 6px 8px;
  border-radius: var(--lc-radius-sm);
  border: 1px solid var(--lc-border);
  background: var(--lc-surface-sunken);
  color: var(--lc-text-muted);
  font-size: 12px;
  line-height: 1.5;
}

.designer-canvas :deep(._fc-json-preview ._fd-struct-editor) {
  flex: 1;
  min-height: 0;
}
</style>
