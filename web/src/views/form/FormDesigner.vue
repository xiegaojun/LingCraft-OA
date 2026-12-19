<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import type { FormPayload } from '@/api/forms';
import { createForm, fetchFormOptions, updateForm } from '@/api/forms';
import { fetchFormFlowBindings, updateFormFlowBindings } from '@/api/flows';
import { fetchButtonCatalog } from '@/api/buttons';
import { ApiError } from '@/api/http';
import { useDesktopStore } from '@/stores/desktop';
import type {
  ButtonItem,
  FlowBindingItem,
  FlowDesignerContext,
  FormButtonConfig,
  FormField,
  FormFieldType,
  FormItem,
  FormLayoutNode,
  SubFormField,
} from '@/types/api';
import {
  FIELD_TYPE_LABELS,
  NESTED_ROW_TABLE_FIELD_TYPES,
  PICKER_CARRY_SOURCE_OPTIONS,
  ROW_TABLE_FIELD_TYPES,
  SUBFORM_FIELD_TYPE_OPTIONS,
  SUBFORM_OPTION_TYPES,
  buildDesignerRules,
  isDisplayNodeBizType,
  normalizeDesignerRules,
  type FieldOverride,
} from './form-schema';
import {
  DESIGNER_BASE_RULE,
  DESIGNER_LOCALE,
  DESIGNER_MENU,
  DESIGNER_UPDATE_DEFAULT_RULE,
  FcDesigner,
  setButtonCatalogOptions,
  setRelationFormOptions,
} from './designer-rules';

/**
 * 表单设计器：内嵌 @form-create/designer（Vue 3），拖入原子组件与组合组件并编辑字段属性。
 * 设计器 JSON 仅作为 schema 来源：保存前规范化为我方字段元数据与布局，由后端校验并建表。
 * 编辑已保存表单时：拖入组件即新增字段（ADD COLUMN）；右侧「字段演进」面板可修改已保存字段的类型
 * （保存前提示数据转换风险，失败则报错并保持原类型）与隐藏/停用（不删除列与数据）。
 */
interface DesignerInstance {
  getRule: () => unknown;
  setRule?: (rules: unknown) => void;
}

interface EvolutionRow {
  name: string;
  label: string;
  originalType: FormFieldType;
  type: FormFieldType;
  hidden: boolean;
}

interface EventRow {
  name: string;
  label: string;
  change: string;
  click: string;
}

type PickerFieldType = 'userPicker' | 'deptPicker' | 'rolePicker';

interface CarryMappingRow {
  source: string;
  target: string;
}

interface CarryGroup {
  fieldName: string;
  label: string;
  pickerType: PickerFieldType;
  rows: CarryMappingRow[];
}

const PICKER_TYPES: PickerFieldType[] = ['userPicker', 'deptPicker', 'rolePicker'];

function isPickerType(type: string): type is PickerFieldType {
  return (PICKER_TYPES as string[]).includes(type);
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
/** 表单设置弹窗（启用草稿 / 合并保存与提交 / 绑定流程 / 按钮配置） */
const settingsVisible = ref(false);
const draftEnabled = ref(props.form?.draftEnabled === true);
const mergeSaveSubmit = ref(props.form?.mergeSaveSubmit === true);
// 表单级配置（标签位置/宽度、尺寸、隐藏必填星号、提交/重置按钮与表单事件）
const labelPosition = ref<'top' | 'left' | 'right'>(props.form?.settings?.labelPosition ?? 'top');
const labelWidth = ref(props.form?.settings?.labelWidth ?? '');
const formSize = ref<'small' | 'default' | 'large'>(props.form?.settings?.size ?? 'default');
const hideRequiredAsterisk = ref(props.form?.settings?.hideRequiredAsterisk === true);
const submitButtonVisible = ref(props.form?.settings?.submitButton?.visible ?? true);
const submitButtonText = ref(props.form?.settings?.submitButton?.text ?? '');
const resetButtonVisible = ref(props.form?.settings?.resetButton?.visible ?? true);
const resetButtonText = ref(props.form?.settings?.resetButton?.text ?? '');
const formEventSubmit = ref(props.form?.settings?.events?.onSubmit ?? '');
const formEventReset = ref(props.form?.settings?.events?.onReset ?? '');

function buildSettingsPayload() {
  const events: Record<string, string> = {};
  if (formEventSubmit.value.trim() !== '') events.onSubmit = formEventSubmit.value;
  if (formEventReset.value.trim() !== '') events.onReset = formEventReset.value;
  return {
    labelPosition: labelPosition.value,
    labelWidth: labelWidth.value.trim(),
    size: formSize.value,
    hideRequiredAsterisk: hideRequiredAsterisk.value,
    submitButton: { visible: submitButtonVisible.value, text: submitButtonText.value.trim() },
    resetButton: { visible: resetButtonVisible.value, text: resetButtonText.value.trim() },
    ...(Object.keys(events).length > 0 ? { events } : {}),
  };
}

// ---------- 表单设置：按钮配置（从按钮目录选择；本地改名/图标/显隐/排序；默认带入提交/保存/保存草稿） ----------
const buttonCatalog = ref<ButtonItem[]>([]);
const buttonConfigs = ref<FormButtonConfig[]>([]);
const buttonToAdd = ref<number | null>(null);

const DEFAULT_BUTTON_CODES = ['action:submit', 'action:save', 'action:saveDraft'];

function initializeButtonConfigs(buttons: ButtonItem[]): void {
  if (props.form) {
    buttonConfigs.value = [...props.form.buttons].sort((a, b) => a.sort - b.sort).map((config) => ({ ...config }));
    return;
  }
  const defaults: FormButtonConfig[] = [];
  let sort = 10;
  for (const code of DEFAULT_BUTTON_CODES) {
    const def = buttons.find((button) => button.code === code);
    if (def) {
      defaults.push({ buttonId: def.id, label: '', icon: '', visible: true, sort });
      sort += 10;
    }
  }
  buttonConfigs.value = defaults;
}

const availableButtons = computed<ButtonItem[]>(() => {
  const used = new Set(buttonConfigs.value.map((config) => config.buttonId));
  return buttonCatalog.value.filter((button) => !used.has(button.id));
});

function buttonDefinitionOf(buttonId: number): ButtonItem | undefined {
  return buttonCatalog.value.find((button) => button.id === buttonId);
}

function buttonConfigLabelOf(config: FormButtonConfig): string {
  return config.label || buttonDefinitionOf(config.buttonId)?.name || `按钮 #${config.buttonId}`;
}

function addButtonConfig(buttonId: number | null): void {
  buttonToAdd.value = null;
  if (buttonId === null || buttonConfigs.value.some((config) => config.buttonId === buttonId)) {
    return;
  }
  buttonConfigs.value.push({
    buttonId,
    label: '',
    icon: '',
    visible: true,
    sort: (buttonConfigs.value.length + 1) * 10,
  });
}

function removeButtonConfig(index: number): void {
  buttonConfigs.value.splice(index, 1);
}

function moveButtonConfig(index: number, delta: number): void {
  const target = index + delta;
  if (target < 0 || target >= buttonConfigs.value.length) {
    return;
  }
  const list = [...buttonConfigs.value];
  [list[index], list[target]] = [list[target], list[index]];
  buttonConfigs.value = list;
}

/** 保存时的按钮配置：排序按当前行顺序归一（10、20…） */
function buildButtonPayload(): FormButtonConfig[] {
  return buttonConfigs.value.map((config, index) => ({
    buttonId: config.buttonId,
    label: config.label.trim(),
    icon: config.icon.trim(),
    visible: config.visible !== false,
    sort: (index + 1) * 10,
  }));
}

// ---------- 表单设置：绑定流程（flow_def.formId 为流程唯一归属；勾选已有流程或跳转新建流程） ----------
const desktop = useDesktopStore();
const bindingFlows = ref<FlowBindingItem[]>([]);
const bindingError = ref('');
const bindingSaving = ref(false);
let unsubscribeTabSaved: (() => void) | null = null;

async function loadFlowBindings(): Promise<void> {
  if (!props.form) {
    return;
  }
  bindingError.value = '';
  try {
    bindingFlows.value = await fetchFormFlowBindings(props.form.id);
  } catch (error) {
    bindingFlows.value = [];
    bindingError.value = error instanceof ApiError || error instanceof Error ? error.message : '流程列表加载失败';
  }
}

async function toggleFlowBinding(flow: FlowBindingItem, checked: boolean): Promise<void> {
  if (!props.form || bindingSaving.value) {
    return;
  }
  const ids = new Set(bindingFlows.value.filter((item) => item.formId === props.form!.id).map((item) => item.id));
  if (checked) {
    ids.add(flow.id);
  } else {
    ids.delete(flow.id);
  }
  bindingSaving.value = true;
  bindingError.value = '';
  try {
    bindingFlows.value = await updateFormFlowBindings(props.form.id, [...ids]);
  } catch (error) {
    bindingError.value = error instanceof ApiError || error instanceof Error ? error.message : '绑定流程保存失败';
  } finally {
    bindingSaving.value = false;
  }
}

/** 跳转新建流程：以当前表单为上下文打开流程设计器子标签（formId 预置，保存即自动绑定本表单） */
function openCreateFlow(): void {
  if (!props.form || !props.windowMenuId) {
    return;
  }
  const context: FlowDesignerContext = { formId: props.form.id, formName: props.form.name };
  settingsVisible.value = false;
  desktop.openDesignerTab(props.windowMenuId, 'flow-designer', { data: context });
}

const isEdit = computed(() => Boolean(props.form));

const typeOptions = (Object.keys(FIELD_TYPE_LABELS) as FormFieldType[]).map((type) => ({
  value: type,
  label: FIELD_TYPE_LABELS[type],
}));

/** 已保存字段的演进状态（改类型 / 隐藏停用），按列名对应设计器画布中的字段 */
const evolutionRows = ref<EvolutionRow[]>(
  props.form
    ? props.form.fields.map((field) => ({
        name: field.name,
        label: field.label,
        originalType: field.type,
        type: field.type,
        hidden: field.hidden === true,
      }))
    : [],
);

const designerConfig = {
  showMenuBar: false,
  showPreviewBtn: false,
  showSaveBtn: false,
  showDevice: false,
  showInputData: false,
  showJsonPreview: false,
  showAi: false,
  showLanguage: false,
  showControl: false,
  showCustomProps: false,
  showEventForm: false,
  showStyleForm: false,
  showPropsForm: true,
  showValidateForm: true,
  showBaseForm: true,
  showFormConfig: false,
  showConfig: true,
  validateOnlyRequired: true,
  fieldReadonly: false,
  autoActive: true,
  exitConfirm: false,
  baseRule: DESIGNER_BASE_RULE,
  updateDefaultRule: DESIGNER_UPDATE_DEFAULT_RULE,
};

onMounted(async () => {
  // 关联表单组件的「目标表单」候选项与按钮业务组件的按钮目录候选项：当前未删除的表单与全局按钮目录
  await Promise.all([
    fetchFormOptions()
      .then((result) => setRelationFormOptions(result.forms))
      .catch(() => setRelationFormOptions([])),
    fetchButtonCatalog()
      .then((buttons) => {
        setButtonCatalogOptions(buttons);
        buttonCatalog.value = buttons;
        initializeButtonConfigs(buttons);
      })
      .catch(() => {
        setButtonCatalogOptions([]);
        buttonCatalog.value = [];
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
  if (!props.form) return;
  await nextTick();
  designerRef.value?.setRule?.(buildDesignerRules(props.form));
  await nextTick();
  refreshEventRows();
});

onUnmounted(() => {
  unsubscribeTabSaved?.();
});

/** 组件事件最小配置入口（完整组件配置面板由后续票扩展）：按设计器当前字段组件列表同步事件行 */
const eventRows = ref<EventRow[]>(
  (props.form?.fields ?? []).map((field) => ({
    name: field.name,
    label: field.label,
    change: field.events?.change ?? '',
    click: field.events?.click ?? '',
  })),
);

/** 带出字段配置：按弹窗选择器字段分组的「源字段 → 目标字段」映射行 */
const carryGroups = ref<CarryGroup[]>([]);
const carryTargetEntries = ref<Array<{ name: string; label: string }>>([]);
const initialCarryOver = new Map<string, CarryMappingRow[]>();
for (const field of props.form?.fields ?? []) {
  if (field.carryOver && field.carryOver.length > 0) {
    initialCarryOver.set(
      field.name,
      field.carryOver.map((mapping) => ({ ...mapping })),
    );
  }
}

function carrySourceOptions(type: PickerFieldType): Array<{ value: string; label: string }> {
  return PICKER_CARRY_SOURCE_OPTIONS[type];
}

function addCarryRow(group: CarryGroup): void {
  group.rows.push({ source: PICKER_CARRY_SOURCE_OPTIONS[group.pickerType][0].value, target: '' });
}

// ---------- 子表单配置（子字段：标签/列名/类型/必填/选项；不可嵌套子表单） ----------

interface SubFieldRow {
  label: string;
  name: string;
  type: string;
  required: boolean;
  optionsText: string;
}

/** 行字段组件类型（统一在「子表单 / 表格表单配置」面板配置列；子表单不可嵌套） */
const ROW_FIELD_BIZ_TYPES = ['subform', ...ROW_TABLE_FIELD_TYPES];

function isRowFieldType(type: string): boolean {
  return ROW_FIELD_BIZ_TYPES.includes(type);
}

function isNestedRowFieldType(type: string): boolean {
  return NESTED_ROW_TABLE_FIELD_TYPES.includes(type as FormField['type']);
}

function toSubFieldRows(subFields: SubFormField[] | undefined): SubFieldRow[] {
  return (subFields ?? []).map((sub) => ({
    label: sub.label,
    name: sub.name,
    type: sub.type,
    required: sub.required,
    optionsText: sub.options
      .map((option) => (option.label === option.value ? option.value : `${option.label}:${option.value}`))
      .join(','),
  }));
}

interface SubformGroup {
  fieldName: string;
  label: string;
  /** 嵌套表格表单（每行带 nestedRows） */
  nested: boolean;
  rows: SubFieldRow[];
  nestedRows: SubFieldRow[];
}

const subformGroups = ref<SubformGroup[]>([]);
const initialSubfields = new Map<string, SubFieldRow[]>();
const initialNestedSubfields = new Map<string, SubFieldRow[]>();
for (const field of props.form?.fields ?? []) {
  if (isRowFieldType(field.type)) {
    initialSubfields.set(field.name, toSubFieldRows(field.subFields));
    if (isNestedRowFieldType(field.type)) {
      initialNestedSubfields.set(field.name, toSubFieldRows(field.nestedSubFields));
    }
  }
}

function isOptionSubType(type: string): boolean {
  return SUBFORM_OPTION_TYPES.includes(type);
}

function addSubfieldRow(group: SubformGroup): void {
  group.rows.push({ label: '', name: '', type: 'input', required: false, optionsText: '' });
}

function addNestedSubfieldRow(group: SubformGroup): void {
  group.nestedRows.push({ label: '', name: '', type: 'input', required: false, optionsText: '' });
}

/** 解析子字段选项文本：「显示:值」或仅值，逗号（中英文）分隔 */
function parseSubOptions(text: string): Array<{ label: string; value: string }> {
  const options: Array<{ label: string; value: string }> = [];
  for (const raw of text.split(/[,，]/)) {
    const item = raw.trim();
    if (!item) {
      continue;
    }
    const colonIndex = item.search(/[:：]/);
    const label = colonIndex >= 0 ? item.slice(0, colonIndex).trim() : item;
    const value = colonIndex >= 0 ? item.slice(colonIndex + 1).trim() : item;
    if (label && value) {
      options.push({ label, value });
    }
  }
  return options;
}

function buildSubFieldRows(rows: SubFieldRow[]): SubFormField[] {
  return rows.map((row) => ({
    name: row.name.trim(),
    label: row.label.trim(),
    type: row.type as SubFormField['type'],
    required: row.required,
    options: isOptionSubType(row.type) ? parseSubOptions(row.optionsText) : [],
  }));
}

/** 保存前把子表单/表格表单配置合并到字段元数据（子表单不可嵌套；嵌套表格表单额外带 nestedSubFields） */
function applySubformConfigs(fields: FormField[]): FormField[] {
  const groups = new Map(subformGroups.value.map((group) => [group.fieldName, group]));
  return fields.map((field) => {
    if (!isRowFieldType(field.type)) {
      return field;
    }
    const group = groups.get(field.name);
    const filled = (group?.rows ?? []).filter((row) => row.label.trim() !== '' || row.name.trim() !== '');
    if (filled.length === 0) {
      throw new Error(
        field.type === 'subform'
          ? `子表单「${field.label}」至少需要一个子字段`
          : `表格表单「${field.label}」至少需要一个列`,
      );
    }
    const subFields = buildSubFieldRows(filled);
    if (!isNestedRowFieldType(field.type)) {
      return { ...field, subFields };
    }
    const nestedFilled = (group?.nestedRows ?? []).filter((row) => row.label.trim() !== '' || row.name.trim() !== '');
    if (nestedFilled.length === 0) {
      throw new Error(`嵌套子表单「${field.label}」至少需要一个嵌套子列`);
    }
    return { ...field, subFields, nestedSubFields: buildSubFieldRows(nestedFilled) };
  });
}

function ruleTitleText(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim();
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    if (typeof record['zh-cn'] === 'string') {
      return record['zh-cn'].trim();
    }
  }
  return '';
}

function collectFieldEntries(input: unknown, out: Array<{ name: string; label: string; bizType: string }>): void {
  if (Array.isArray(input)) {
    for (const item of input) {
      collectFieldEntries(item, out);
    }
    return;
  }
  if (!input || typeof input !== 'object') {
    return;
  }
  const rule = input as Record<string, unknown>;
  const ruleProps = (rule.props ?? {}) as Record<string, unknown>;
  const bizType = typeof ruleProps.lcBizType === 'string' ? ruleProps.lcBizType : '';
  const isNonField = isDisplayNodeBizType(bizType);
  if (!isNonField && typeof rule.field === 'string' && rule.field.trim()) {
    const name = rule.field.trim();
    const label = ruleTitleText(rule.title) || ruleTitleText(ruleProps.label) || name;
    out.push({ name, label, bizType });
  }
  if (rule.children) {
    collectFieldEntries(rule.children, out);
  }
}

/** 组件配置开放：校验规则 / 样式 / 自定义 props / 字段联动 control / 计算字段公式（按字段列名配置） */
interface ComponentConfigRow {
  name: string;
  label: string;
  minLength: string;
  maxLength: string;
  pattern: string;
  patternMessage: string;
  customPattern: string;
  customMessage: string;
  styleId: string;
  styleClass: string;
  styleText: string;
  propsText: string;
  computed: string;
  showLogic: 'and' | 'or';
  showLines: string;
  disableLogic: 'and' | 'or';
  disableLines: string;
}

function emptyConfigRow(name: string, label: string): ComponentConfigRow {
  return {
    name,
    label,
    minLength: '',
    maxLength: '',
    pattern: '',
    patternMessage: '',
    customPattern: '',
    customMessage: '',
    styleId: '',
    styleClass: '',
    styleText: '',
    propsText: '',
    computed: '',
    showLogic: 'and',
    showLines: '',
    disableLogic: 'and',
    disableLines: '',
  };
}

function formatConditionLines(group?: {
  logic: 'and' | 'or';
  conditions: Array<{ field: string; operator: string; value?: unknown }>;
}): string {
  if (!group || !Array.isArray(group.conditions)) return '';
  return group.conditions
    .map((condition) => {
      const value =
        condition.value === undefined || condition.value === null
          ? ''
          : Array.isArray(condition.value)
            ? condition.value.map((item) => String(item)).join(',')
            : String(condition.value);
      return `${condition.field} ${condition.operator}${value !== '' ? ` ${value}` : ''}`;
    })
    .join('\n');
}

function buildConfigRow(field: FormField): ComponentConfigRow {
  const row = emptyConfigRow(field.name, field.label);
  for (const rule of field.rules ?? []) {
    if (rule.type === 'minLength') row.minLength = String(rule.value);
    else if (rule.type === 'maxLength') row.maxLength = String(rule.value);
    else if (rule.type === 'pattern') {
      row.pattern = String(rule.value);
      row.patternMessage = rule.message ?? '';
    } else if (rule.type === 'custom') {
      row.customPattern = String(rule.value);
      row.customMessage = rule.message ?? '';
    }
  }
  row.styleId = field.style?.id ?? '';
  row.styleClass = field.style?.className ?? '';
  row.styleText = field.style?.style ?? '';
  row.propsText = Object.entries(field.props ?? {})
    .map(([key, value]) => `${key}=${String(value)}`)
    .join('\n');
  row.computed = field.computed ?? '';
  row.showLogic = field.control?.show?.logic ?? 'and';
  row.showLines = formatConditionLines(field.control?.show);
  row.disableLogic = field.control?.disable?.logic ?? 'and';
  row.disableLines = formatConditionLines(field.control?.disable);
  return row;
}

const initialComponentRows = new Map<string, ComponentConfigRow>(
  (props.form?.fields ?? []).map((field) => [field.name, buildConfigRow(field)]),
);
const componentConfigRows = ref<ComponentConfigRow[]>((props.form?.fields ?? []).map((field) => buildConfigRow(field)));

function parseConditionGroupLines(
  logic: 'and' | 'or',
  text: string,
): { logic: 'and' | 'or'; conditions: Array<{ field: string; operator: string; value?: unknown }> } | null {
  const conditions: Array<{ field: string; operator: string; value?: unknown }> = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const matched = /^([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z]+)(?:\s+([\s\S]+))?$/.exec(line);
    if (!matched) {
      throw new Error(`联动条件「${line}」格式应为：字段名 运算符 [值]`);
    }
    const field = matched[1];
    const operator = matched[2];
    const rest = matched[3];
    const condition: { field: string; operator: string; value?: unknown } = { field, operator };
    if (rest !== undefined && rest.trim() !== '' && operator !== 'isNull' && operator !== 'notNull') {
      const valueText = rest.trim();
      if (operator === 'between' || operator === 'in' || operator === 'notIn') {
        condition.value = valueText
          .split(/[,，]/)
          .map((item) => item.trim())
          .filter((item) => item !== '');
      } else if (valueText === 'true') {
        condition.value = true;
      } else if (valueText === 'false') {
        condition.value = false;
      } else {
        condition.value = valueText;
      }
    }
    conditions.push(condition);
  }
  return conditions.length > 0 ? { logic, conditions } : null;
}

function parseCustomPropsText(text: string): Record<string, string | number | boolean> | null {
  const customProps: Record<string, string | number | boolean> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const index = line.indexOf('=');
    if (index <= 0) {
      throw new Error(`自定义属性「${line}」格式应为：属性名=值`);
    }
    const key = line.slice(0, index).trim();
    const valueText = line.slice(index + 1).trim();
    if (valueText === 'true') customProps[key] = true;
    else if (valueText === 'false') customProps[key] = false;
    else if (/^-?\d+(\.\d+)?$/.test(valueText)) customProps[key] = Number(valueText);
    else customProps[key] = valueText;
  }
  return Object.keys(customProps).length > 0 ? customProps : null;
}

/** 保存前把组件配置面板内容合并到字段元数据（校验规则/样式/自定义 props/联动/计算公式） */
function applyComponentConfigs(fields: FormField[]): FormField[] {
  const rows = new Map(componentConfigRows.value.map((row) => [row.name, row]));
  return fields.map((field) => {
    const row = rows.get(field.name);
    if (!row) return field;
    const next: FormField = { ...field };
    const rules: NonNullable<FormField['rules']> = [];
    const addLength = (type: 'minLength' | 'maxLength', text: string, label: string): void => {
      if (text.trim() === '') return;
      const value = Number(text.trim());
      if (!Number.isInteger(value) || value < 1) {
        throw new Error(`字段「${field.label}」的${label}必须为正整数`);
      }
      rules.push({ type, value });
    };
    addLength('minLength', row.minLength, '最小长度');
    addLength('maxLength', row.maxLength, '最大长度');
    if (row.pattern.trim() !== '') {
      rules.push(
        row.patternMessage.trim()
          ? { type: 'pattern', value: row.pattern.trim(), message: row.patternMessage.trim() }
          : { type: 'pattern', value: row.pattern.trim() },
      );
    }
    if (row.customPattern.trim() !== '') {
      rules.push(
        row.customMessage.trim()
          ? { type: 'custom', value: row.customPattern.trim(), message: row.customMessage.trim() }
          : { type: 'custom', value: row.customPattern.trim() },
      );
    }
    if (rules.length > 0) next.rules = rules;
    else delete next.rules;

    const style: NonNullable<FormField['style']> = {};
    if (row.styleId.trim()) style.id = row.styleId.trim();
    if (row.styleClass.trim()) style.className = row.styleClass.trim();
    if (row.styleText.trim()) style.style = row.styleText.trim();
    if (Object.keys(style).length > 0) next.style = style;
    else delete next.style;

    const customProps = parseCustomPropsText(row.propsText);
    if (customProps) next.props = customProps;
    else delete next.props;

    if (row.computed.trim() !== '') next.computed = row.computed.trim();
    else delete next.computed;

    const control: NonNullable<FormField['control']> = {};
    const show = parseConditionGroupLines(row.showLogic, row.showLines);
    if (show) control.show = show;
    const disable = parseConditionGroupLines(row.disableLogic, row.disableLines);
    if (disable) control.disable = disable;
    if (Object.keys(control).length > 0) next.control = control;
    else delete next.control;
    return next;
  });
}

/** 从设计器当前规则同步字段组件列表（保留已填写的变更/点击事件脚本、带出字段映射与组件配置） */
function refreshEventRows(): void {
  let rules: unknown;
  try {
    rules = designerRef.value?.getRule?.();
  } catch {
    return;
  }
  if (!rules) {
    return;
  }
  const entries: Array<{ name: string; label: string; bizType: string }> = [];
  collectFieldEntries(rules, entries);
  const existing = new Map(eventRows.value.map((row) => [row.name, row]));
  const seen = new Set<string>();
  const rows: EventRow[] = [];
  for (const entry of entries) {
    if (seen.has(entry.name)) {
      continue;
    }
    seen.add(entry.name);
    const prev = existing.get(entry.name);
    rows.push({
      name: entry.name,
      label: entry.label || prev?.label || entry.name,
      change: prev?.change ?? '',
      click: prev?.click ?? '',
    });
  }
  eventRows.value = rows;

  // 带出字段：弹窗选择器字段的源字段→目标字段映射行（目标候选为隐藏域与普通字段）
  const existingGroups = new Map(carryGroups.value.map((group) => [group.fieldName, group]));
  const pickerEntries = entries.filter((entry) => isPickerType(entry.bizType));
  carryGroups.value = pickerEntries.map((entry) => {
    const prev = existingGroups.get(entry.name);
    const rowsOfGroup = prev ? prev.rows : (initialCarryOver.get(entry.name) ?? []).map((row) => ({ ...row }));
    return {
      fieldName: entry.name,
      label: entry.label || entry.name,
      pickerType: entry.bizType as PickerFieldType,
      rows: rowsOfGroup,
    };
  });
  carryTargetEntries.value = entries
    .filter((entry) => entry.bizType === '' || entry.bizType === 'hidden')
    .map((entry) => ({ name: entry.name, label: entry.label || entry.name }));

  // 子表单 / 表格表单：按画布上的行字段组件同步列配置分组（保留已编辑的行）
  const existingSubforms = new Map(subformGroups.value.map((group) => [group.fieldName, group]));
  subformGroups.value = entries
    .filter((entry) => isRowFieldType(entry.bizType))
    .map((entry) => {
      const prev = existingSubforms.get(entry.name);
      const rows = prev ? prev.rows : (initialSubfields.get(entry.name) ?? []).map((row) => ({ ...row }));
      const nestedRows = prev
        ? prev.nestedRows
        : (initialNestedSubfields.get(entry.name) ?? []).map((row) => ({ ...row }));
      return {
        fieldName: entry.name,
        label: entry.label || entry.name,
        nested: isNestedRowFieldType(entry.bizType),
        rows,
        nestedRows,
      };
    });

  // 组件配置：按画布字段同步配置行（保留已编辑内容，新建字段给空白行）
  const existingConfigs = new Map(componentConfigRows.value.map((row) => [row.name, row]));
  componentConfigRows.value = rows.map((row) => {
    const prev = existingConfigs.get(row.name) ?? initialComponentRows.get(row.name);
    if (prev) {
      return { ...prev, label: row.label || prev.label };
    }
    return emptyConfigRow(row.name, row.label || row.name);
  });
}

/** 保存前把带出字段映射合并到弹窗选择器字段元数据（无效/未选目标的空行忽略） */
function applyCarryOverToFields(fields: FormField[]): FormField[] {
  const rowsByField = new Map(carryGroups.value.map((group) => [group.fieldName, group.rows]));
  return fields.map((field) => {
    if (!isPickerType(field.type)) {
      return field;
    }
    const rows = rowsByField.get(field.name);
    if (!rows) {
      return field;
    }
    const cleaned = rows
      .filter((row) => row.source !== '' && row.target !== '')
      .map((row) => ({ source: row.source, target: row.target }));
    if (cleaned.length === 0) {
      const { carryOver: _removed, ...rest } = field;
      return rest;
    }
    return { ...field, carryOver: cleaned };
  });
}

/** 保存前把事件面板中的脚本合并到字段元数据（空白事件不发送；语法由后端编译校验） */
function applyEventsToFields(fields: FormField[]): FormField[] {
  const rowsByName = new Map(eventRows.value.map((row) => [row.name, row]));
  return fields.map((field) => {
    const row = rowsByName.get(field.name);
    if (!row) {
      return field;
    }
    const events: Record<string, string> = {};
    if (row.change.trim() !== '') {
      events.change = row.change;
    }
    if (row.click.trim() !== '') {
      events.click = row.click;
    }
    if (Object.keys(events).length === 0) {
      return field;
    }
    return { ...field, events };
  });
}

// ---------- JSON 导入/导出（设计器 JSON 与规范化 schema） ----------
const jsonDialogVisible = ref(false);
const jsonDialogMode = ref<'import' | 'export'>('export');
const jsonText = ref('');
const jsonError = ref('');

function openExportJson(): void {
  jsonError.value = '';
  let rules: unknown;
  try {
    rules = designerRef.value?.getRule?.() ?? [];
  } catch {
    rules = [];
  }
  let schema: { fields: FormField[]; layout: FormLayoutNode[] } | null = null;
  try {
    const normalized = normalizeDesignerRules(rules, buildOverrides());
    schema = {
      fields: applyComponentConfigs(
        applySubformConfigs(applyCarryOverToFields(applyEventsToFields(normalized.fields))),
      ),
      layout: normalized.layout,
    };
  } catch (error) {
    jsonError.value = error instanceof Error ? error.message : '规范化 schema 生成失败';
  }
  jsonText.value = JSON.stringify({ version: 1, designerRules: rules, schema }, null, 2);
  jsonDialogMode.value = 'export';
  jsonDialogVisible.value = true;
}

function openImportJson(): void {
  jsonDialogMode.value = 'import';
  jsonText.value = '';
  jsonError.value = '';
  jsonDialogVisible.value = true;
}

/** 导入规范化 schema 时回填右侧配置面板（事件/组件配置/带出字段/子字段/字段演进） */
function restoreFromSchema(fields: FormField[]): void {
  eventRows.value = fields.map((field) => ({
    name: field.name,
    label: field.label,
    change: field.events?.change ?? '',
    click: field.events?.click ?? '',
  }));
  componentConfigRows.value = fields.map((field) => buildConfigRow(field));
  initialCarryOver.clear();
  initialSubfields.clear();
  initialNestedSubfields.clear();
  carryGroups.value = [];
  carryTargetEntries.value = [];
  subformGroups.value = [];
  for (const field of fields) {
    if (field.carryOver && field.carryOver.length > 0) {
      initialCarryOver.set(
        field.name,
        field.carryOver.map((mapping) => ({ ...mapping })),
      );
    }
    if (isRowFieldType(field.type)) {
      initialSubfields.set(field.name, toSubFieldRows(field.subFields));
      if (isNestedRowFieldType(field.type)) {
        initialNestedSubfields.set(field.name, toSubFieldRows(field.nestedSubFields));
      }
    }
  }
  evolutionRows.value = fields.map((field) => ({
    name: field.name,
    label: field.label,
    originalType: field.type,
    type: field.type,
    hidden: field.hidden === true,
  }));
}

function confirmImportJson(): void {
  jsonError.value = '';
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText.value);
  } catch {
    jsonError.value = 'JSON 解析失败，请检查格式';
    return;
  }
  let rules: unknown;
  let schemaFields: FormField[] | null = null;
  let schemaLayout: FormLayoutNode[] | null = null;
  if (Array.isArray(parsed)) {
    rules = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const payload = parsed as Record<string, unknown>;
    const schema =
      payload.schema && typeof payload.schema === 'object' ? (payload.schema as Record<string, unknown>) : null;
    if (schema && Array.isArray(schema.fields) && Array.isArray(schema.layout)) {
      schemaFields = schema.fields as FormField[];
      schemaLayout = schema.layout as FormLayoutNode[];
    }
    if (Array.isArray(payload.designerRules)) {
      rules = payload.designerRules;
    } else if (schemaFields && schemaLayout) {
      rules = buildDesignerRules({ fields: schemaFields, layout: schemaLayout });
    } else {
      jsonError.value = 'JSON 需包含 designerRules 数组或 schema（fields 与 layout）';
      return;
    }
  } else {
    jsonError.value = 'JSON 格式不正确';
    return;
  }
  try {
    normalizeDesignerRules(rules, buildOverrides());
  } catch (error) {
    jsonError.value = error instanceof Error ? error.message : '导入数据不合法';
    return;
  }
  if (schemaFields) {
    restoreFromSchema(schemaFields);
  } else {
    initialComponentRows.clear();
    componentConfigRows.value = [];
  }
  designerRef.value?.setRule?.(rules);
  jsonDialogVisible.value = false;
  void nextTick(() => refreshEventRows());
  ElMessage.success('JSON 已导入');
}

function downloadJson(): void {
  const blob = new Blob([jsonText.value], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${name.value.trim() || 'form'}.json`;
  link.click();
  URL.revokeObjectURL(url);
}

function handleCancel(): void {
  emit('cancel');
}

/** 已保存字段的演进覆盖：仅包含当前面板中的字段（新增字段由设计器规则本身决定） */
function buildOverrides(): Record<string, FieldOverride> {
  const overrides: Record<string, FieldOverride> = {};
  for (const row of evolutionRows.value) {
    overrides[row.name] = { type: row.type, hidden: row.hidden };
  }
  return overrides;
}

/** 修改字段类型前提示数据转换风险；取消返回 false */
async function confirmTypeChanges(fields: FormField[]): Promise<boolean> {
  const changed = evolutionRows.value.filter((row) => row.type !== row.originalType);
  if (changed.length === 0) {
    return true;
  }
  const labelByName = new Map(fields.map((field) => [field.name, field.label]));
  const detail = changed
    .map(
      (row) =>
        `${labelByName.get(row.name) ?? row.label}（${FIELD_TYPE_LABELS[row.originalType]} → ${FIELD_TYPE_LABELS[row.type]}）`,
    )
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

async function handleSave(): Promise<void> {
  if (saving.value) return;
  errorMessage.value = '';
  const formName = name.value.trim();
  if (!formName) {
    errorMessage.value = '请输入表单名称';
    return;
  }
  // 先同步画布字段列表（组件事件 / 带出字段配置依赖最新字段集合）
  refreshEventRows();
  let rules: unknown;
  try {
    rules = designerRef.value?.getRule?.();
  } catch {
    errorMessage.value = '设计器数据读取失败，请稍后重试';
    return;
  }
  let fields: FormField[];
  let layout;
  try {
    const schema = normalizeDesignerRules(rules, buildOverrides());
    fields = applyComponentConfigs(applySubformConfigs(applyCarryOverToFields(applyEventsToFields(schema.fields))));
    layout = schema.layout;
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '表单设计数据不合法';
    return;
  }

  if (props.form && !(await confirmTypeChanges(fields))) {
    return;
  }

  saving.value = true;
  try {
    let saved: FormItem;
    if (props.form) {
      saved = await updateForm(props.form.id, {
        name: formName,
        fields,
        layout,
        draftEnabled: draftEnabled.value,
        mergeSaveSubmit: mergeSaveSubmit.value,
        buttons: buildButtonPayload(),
        settings: buildSettingsPayload(),
      });
      ElMessage.success('表单已保存');
    } else {
      const payload: FormPayload = {
        name: formName,
        fields,
        layout,
        draftEnabled: draftEnabled.value,
        mergeSaveSubmit: mergeSaveSubmit.value,
        buttons: buildButtonPayload(),
        settings: buildSettingsPayload(),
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
    <header class="designer-toolbar">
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
            ? '拖入组件即新增字段；右侧可修改已保存字段类型（保存前提示数据转换风险）或隐藏/停用'
            : '拖入原子/组合/业务组件（关联表单需选目标表单，流水号可设前缀）；保存后按字段创建业务表'
        }}
      </span>
      <el-button type="primary" size="small" data-testid="designer-settings-btn" @click="settingsVisible = true">
        表单设置
      </el-button>
      <el-button size="small" data-testid="designer-export-json" @click="openExportJson">导出 JSON</el-button>
      <el-button size="small" data-testid="designer-import-json" @click="openImportJson">导入 JSON</el-button>
      <el-button type="primary" size="small" :loading="saving" data-testid="designer-save" @click="handleSave">
        保存表单
      </el-button>
    </header>

    <el-dialog
      v-model="settingsVisible"
      title="表单设置"
      width="560px"
      append-to-body
      data-testid="designer-settings-dialog"
    >
      <div class="settings-section" data-testid="settings-switches">
        <div class="settings-row">
          <div class="settings-label">
            <span>启用草稿</span>
            <small>运行时显示「保存草稿」按钮：跳过必填校验，保存未提交审批的草稿记录</small>
          </div>
          <el-switch v-model="draftEnabled" data-testid="settings-draft-enabled" />
        </div>
        <div class="settings-row">
          <div class="settings-label">
            <span>合并保存与提交</span>
            <small>运行时不显示单独「保存」按钮，只显示「提交」按钮（一步保存并发起审批）</small>
          </div>
          <el-switch v-model="mergeSaveSubmit" data-testid="settings-merge-save-submit" />
        </div>
      </div>

      <div class="settings-section" data-testid="settings-form-config">
        <div class="settings-subtitle">表单配置</div>
        <div class="settings-row">
          <div class="settings-label"><span>标签位置</span><small>label-position：顶部 / 左对齐 / 右对齐</small></div>
          <el-select v-model="labelPosition" size="small" class="config-select" data-testid="settings-label-position">
            <el-option label="顶部" value="top" />
            <el-option label="左对齐" value="left" />
            <el-option label="右对齐" value="right" />
          </el-select>
        </div>
        <div class="settings-row">
          <div class="settings-label"><span>标签宽度</span><small>如 120px 或 30%（左/右对齐时生效）</small></div>
          <el-input
            v-model="labelWidth"
            size="small"
            class="config-select"
            placeholder="如 120px"
            data-testid="settings-label-width"
          />
        </div>
        <div class="settings-row">
          <div class="settings-label"><span>表单尺寸</span><small>控件尺寸</small></div>
          <el-select v-model="formSize" size="small" class="config-select" data-testid="settings-form-size">
            <el-option label="小" value="small" />
            <el-option label="默认" value="default" />
            <el-option label="大" value="large" />
          </el-select>
        </div>
        <div class="settings-row">
          <div class="settings-label"><span>隐藏必填星号</span><small>隐藏必填项标签前的红色星号</small></div>
          <el-switch v-model="hideRequiredAsterisk" data-testid="settings-hide-asterisk" />
        </div>
        <div class="settings-row">
          <div class="settings-label"><span>提交按钮</span><small>显示与文案（留空用默认文案）</small></div>
          <div class="config-inline">
            <el-switch v-model="submitButtonVisible" data-testid="settings-submit-visible" />
            <el-input v-model="submitButtonText" size="small" placeholder="提交" data-testid="settings-submit-text" />
          </div>
        </div>
        <div class="settings-row">
          <div class="settings-label"><span>重置按钮</span><small>显示与文案（留空用「重置」）</small></div>
          <div class="config-inline">
            <el-switch v-model="resetButtonVisible" data-testid="settings-reset-visible" />
            <el-input v-model="resetButtonText" size="small" placeholder="重置" data-testid="settings-reset-text" />
          </div>
        </div>
      </div>

      <div class="settings-section" data-testid="settings-form-events">
        <div class="settings-subtitle">表单事件</div>
        <p class="settings-hint">
          脚本在用户浏览器中执行，出错会提示且不影响表单其它功能；保存时仅做语法校验（不执行）。onSubmit
          在保存成功后执行，onReset 在重置后执行，可使用 api 与 ctx。
        </p>
        <el-input
          v-model="formEventSubmit"
          type="textarea"
          :rows="2"
          placeholder="onSubmit 事件脚本"
          data-testid="settings-event-submit"
        />
        <el-input
          v-model="formEventReset"
          type="textarea"
          :rows="2"
          placeholder="onReset 事件脚本"
          data-testid="settings-event-reset"
        />
      </div>

      <div class="settings-section settings-buttons" data-testid="settings-buttons">
        <div class="settings-subtitle">按钮配置</div>
        <p class="settings-hint">
          从按钮目录选择按钮，可本地改名/图标/显隐/排序；默认带入提交/保存/保存草稿。标准按钮走内置语义，自定义按钮执行其
          JS 脚本。
        </p>
        <p v-if="buttonConfigs.length === 0" class="settings-hint" data-testid="settings-buttons-empty">
          未配置按钮，运行时使用默认按钮行为。
        </p>
        <div
          v-for="(config, index) in buttonConfigs"
          :key="config.buttonId"
          class="settings-button-row"
          :data-testid="`settings-button-row-${config.buttonId}`"
        >
          <div class="settings-button-head">
            <span class="settings-button-name">{{ buttonConfigLabelOf(config) }}</span>
            <div class="settings-button-actions">
              <el-button
                size="small"
                link
                :disabled="index === 0"
                :data-testid="`settings-button-up-${config.buttonId}`"
                @click="moveButtonConfig(index, -1)"
              >
                上移
              </el-button>
              <el-button
                size="small"
                link
                :disabled="index === buttonConfigs.length - 1"
                :data-testid="`settings-button-down-${config.buttonId}`"
                @click="moveButtonConfig(index, 1)"
              >
                下移
              </el-button>
              <el-button
                size="small"
                link
                type="danger"
                :data-testid="`settings-button-remove-${config.buttonId}`"
                @click="removeButtonConfig(index)"
              >
                移除
              </el-button>
            </div>
          </div>
          <div class="settings-button-fields">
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
        <div class="settings-actions">
          <el-select
            v-model="buttonToAdd"
            size="small"
            class="settings-button-add"
            placeholder="从按钮目录添加按钮"
            data-testid="settings-button-add"
            @change="addButtonConfig"
          >
            <el-option
              v-for="button in availableButtons"
              :key="button.id"
              :label="`${button.name}（${button.code}）`"
              :value="button.id"
            />
          </el-select>
        </div>
      </div>

      <div class="settings-section settings-flows" data-testid="settings-flows">
        <div class="settings-subtitle">绑定流程</div>
        <p class="settings-hint">
          展示并绑定本表单的流程：勾选已有流程（流程归属唯一表单，勾选其它表单的流程会改绑到本表单），取消勾选即解绑；也可新建流程并自动带入本表单。
        </p>
        <p v-if="!props.form" class="settings-hint" data-testid="settings-flows-disabled">
          保存表单后可绑定流程与新建流程。
        </p>
        <template v-else>
          <p v-if="bindingError" class="settings-error" data-testid="settings-flows-error">{{ bindingError }}</p>
          <p v-if="bindingFlows.length === 0" class="settings-hint" data-testid="settings-flows-empty">
            暂无已有流程，可点击「新建流程」创建并绑定。
          </p>
          <div
            v-for="flow in bindingFlows"
            :key="flow.id"
            class="settings-flow-row"
            :data-testid="`settings-flow-option-${flow.id}`"
          >
            <el-checkbox
              :model-value="flow.formId === props.form.id"
              :disabled="bindingSaving"
              @change="toggleFlowBinding(flow, Boolean($event))"
            >
              {{ flow.name }}
            </el-checkbox>
            <span v-if="flow.formId !== null && flow.formId !== props.form.id" class="settings-flow-owner">
              当前归属：{{ flow.formName || `#${flow.formId}` }}
            </span>
          </div>
          <div class="settings-actions">
            <el-button size="small" data-testid="settings-create-flow" @click="openCreateFlow">新建流程</el-button>
          </div>
        </template>
      </div>
      <template #footer>
        <el-button size="small" type="primary" data-testid="settings-confirm" @click="settingsVisible = false">
          确定
        </el-button>
      </template>
    </el-dialog>

    <el-dialog
      v-model="jsonDialogVisible"
      :title="jsonDialogMode === 'export' ? '导出 JSON' : '导入 JSON'"
      width="680px"
      append-to-body
      data-testid="designer-json-dialog"
    >
      <p class="settings-hint">
        导出内容包含设计器 JSON（designerRules）与规范化 schema（fields + layout）；导入可粘贴二者之一或完整导出内容。
      </p>
      <el-input
        v-model="jsonText"
        type="textarea"
        :rows="14"
        :readonly="jsonDialogMode === 'export'"
        placeholder="粘贴导出的 JSON，或 { designerRules } / schema（fields + layout）"
        data-testid="designer-json-text"
      />
      <p v-if="jsonError" class="settings-error" data-testid="designer-json-error">{{ jsonError }}</p>
      <template #footer>
        <el-button
          v-if="jsonDialogMode === 'export'"
          size="small"
          type="primary"
          data-testid="designer-json-download"
          @click="downloadJson"
        >
          下载文件
        </el-button>
        <el-button
          v-if="jsonDialogMode === 'import'"
          size="small"
          type="primary"
          data-testid="designer-json-confirm"
          @click="confirmImportJson"
        >
          导入
        </el-button>
        <el-button size="small" data-testid="designer-json-close" @click="jsonDialogVisible = false">关闭</el-button>
      </template>
    </el-dialog>

    <el-alert
      v-if="errorMessage"
      :title="errorMessage"
      type="error"
      :closable="false"
      show-icon
      class="designer-error"
      data-testid="designer-error"
    />

    <div class="designer-body">
      <div class="designer-canvas">
        <FcDesigner
          ref="designerRef"
          :menu="DESIGNER_MENU"
          :config="designerConfig"
          :locale="DESIGNER_LOCALE"
          height="100%"
        />
      </div>

      <aside class="designer-side">
        <section class="designer-events" data-testid="designer-events">
          <div class="evolution-title">组件事件</div>
          <p class="evolution-tip">
            事件脚本在用户浏览器中执行，出错会提示且不影响表单其它功能；保存时仅做语法校验（不执行）。仅拥有表单设计权限的管理员可配置。
          </p>
          <div class="events-toolbar">
            <el-button size="small" data-testid="designer-events-sync" @click="refreshEventRows">
              同步组件列表
            </el-button>
          </div>
          <p v-if="eventRows.length === 0" class="events-empty" data-testid="designer-events-empty">
            拖入字段组件后点击「同步组件列表」，可配置 change / click 事件脚本（按钮组件的点击脚本在右侧属性面板配置）。
          </p>
          <div
            v-for="row in eventRows"
            :key="row.name"
            class="evolution-row"
            :data-testid="`designer-event-row-${row.name}`"
          >
            <div class="evolution-field">
              <span class="evolution-label">{{ row.label }}</span>
              <code class="evolution-name">{{ row.name }}</code>
            </div>
            <el-input
              v-model="row.change"
              type="textarea"
              :rows="2"
              placeholder="变更事件（change）脚本，可使用 api 与 ctx"
              :data-testid="`designer-event-change-${row.name}`"
            />
            <el-input
              v-model="row.click"
              type="textarea"
              :rows="2"
              placeholder="点击事件（click）脚本，可使用 api 与 ctx"
              :data-testid="`designer-event-click-${row.name}`"
            />
          </div>
        </section>

        <section class="designer-component-config" data-testid="designer-component-config">
          <div class="evolution-title">组件配置</div>
          <p class="evolution-tip">
            校验规则（长度/正则/自定义规则）、样式（id/class/行内样式）、自定义 props（每行
            属性名=值）、计算公式（安全表达式，如 IF(amount>100,1,0)）与字段联动（每行：字段 运算符 [值]，运算符用统一
            15 种）；点击「同步组件列表」读取最新字段。
          </p>
          <p v-if="componentConfigRows.length === 0" class="events-empty" data-testid="designer-config-empty">
            拖入字段组件后点击「同步组件列表」，可配置校验/样式/自定义属性/联动/公式。
          </p>
          <div
            v-for="row in componentConfigRows"
            :key="row.name"
            class="evolution-row"
            :data-testid="`designer-config-row-${row.name}`"
          >
            <div class="evolution-field">
              <span class="evolution-label">{{ row.label }}</span>
              <code class="evolution-name">{{ row.name }}</code>
            </div>
            <div class="config-grid">
              <el-input
                v-model="row.minLength"
                size="small"
                placeholder="最小长度"
                :data-testid="`designer-config-minlength-${row.name}`"
              />
              <el-input
                v-model="row.maxLength"
                size="small"
                placeholder="最大长度"
                :data-testid="`designer-config-maxlength-${row.name}`"
              />
              <el-input
                v-model="row.pattern"
                size="small"
                placeholder="正则（如 ^[A-Z]+$）"
                :data-testid="`designer-config-pattern-${row.name}`"
              />
              <el-input
                v-model="row.patternMessage"
                size="small"
                placeholder="正则提示"
                :data-testid="`designer-config-pattern-msg-${row.name}`"
              />
              <el-input
                v-model="row.customPattern"
                size="small"
                placeholder="自定义规则正则"
                :data-testid="`designer-config-custom-${row.name}`"
              />
              <el-input
                v-model="row.customMessage"
                size="small"
                placeholder="自定义规则提示"
                :data-testid="`designer-config-custom-msg-${row.name}`"
              />
              <el-input
                v-model="row.styleId"
                size="small"
                placeholder="样式 id"
                :data-testid="`designer-config-style-id-${row.name}`"
              />
              <el-input
                v-model="row.styleClass"
                size="small"
                placeholder="样式 class"
                :data-testid="`designer-config-style-class-${row.name}`"
              />
              <el-input
                v-model="row.styleText"
                size="small"
                placeholder="行内样式（如 width: 240px）"
                :data-testid="`designer-config-style-text-${row.name}`"
              />
              <el-input
                v-model="row.computed"
                size="small"
                placeholder="计算公式（如 ROUND(amount*1.1,2)）"
                :data-testid="`designer-config-computed-${row.name}`"
              />
            </div>
            <el-input
              v-model="row.propsText"
              type="textarea"
              :rows="2"
              placeholder="自定义 props（每行：属性名=值，如 maxlength=20）"
              :data-testid="`designer-config-props-${row.name}`"
            />
            <div class="config-control-row">
              <el-select
                v-model="row.showLogic"
                size="small"
                class="config-logic-select"
                :data-testid="`designer-config-show-logic-${row.name}`"
              >
                <el-option label="且" value="and" />
                <el-option label="或" value="or" />
              </el-select>
              <el-input
                v-model="row.showLines"
                type="textarea"
                :rows="2"
                placeholder="显示联动（每行：字段 运算符 [值]，如 status eq done）"
                :data-testid="`designer-config-show-${row.name}`"
              />
            </div>
            <div class="config-control-row">
              <el-select
                v-model="row.disableLogic"
                size="small"
                class="config-logic-select"
                :data-testid="`designer-config-disable-logic-${row.name}`"
              >
                <el-option label="且" value="and" />
                <el-option label="或" value="or" />
              </el-select>
              <el-input
                v-model="row.disableLines"
                type="textarea"
                :rows="2"
                placeholder="禁用联动（每行：字段 运算符 [值]）"
                :data-testid="`designer-config-disable-${row.name}`"
              />
            </div>
          </div>
        </section>

        <section class="designer-subform" data-testid="designer-subform-config">
          <div class="evolution-title">子表单 / 表格表单配置</div>
          <p class="evolution-tip">
            拖入子表单或表格表单族组件并点击「同步组件列表」后配置列（标签/列名/类型/必填/选项；选项格式「显示:值」逗号分隔）；子表单内不可再嵌套子表单，嵌套表格表单可额外配置嵌套子表列（保存在每行
            nestedRows）。
          </p>
          <p v-if="subformGroups.length === 0" class="events-empty" data-testid="designer-subform-empty">
            暂未添加子表单组件。
          </p>
          <div
            v-for="group in subformGroups"
            :key="group.fieldName"
            class="evolution-row"
            :data-testid="`subform-group-${group.fieldName}`"
          >
            <div class="evolution-field">
              <span class="evolution-label">{{ group.label }}</span>
              <code class="evolution-name">{{ group.fieldName }}</code>
            </div>
            <div
              v-for="(row, index) in group.rows"
              :key="index"
              class="subform-row"
              :data-testid="`subform-row-${group.fieldName}-${index}`"
            >
              <el-input
                v-model="row.label"
                size="small"
                placeholder="子字段标签"
                :data-testid="`sub-label-${group.fieldName}-${index}`"
              />
              <el-input
                v-model="row.name"
                size="small"
                placeholder="子列名（小写字母开头）"
                :data-testid="`sub-name-${group.fieldName}-${index}`"
              />
              <el-select
                v-model="row.type"
                size="small"
                class="subform-type"
                :data-testid="`sub-type-${group.fieldName}-${index}`"
              >
                <el-option
                  v-for="option in SUBFORM_FIELD_TYPE_OPTIONS"
                  :key="option.value"
                  :label="option.label"
                  :value="option.value"
                />
              </el-select>
              <div class="subform-row-tail">
                <el-switch
                  v-model="row.required"
                  size="small"
                  active-text="必填"
                  :data-testid="`sub-required-${group.fieldName}-${index}`"
                />
                <el-button
                  size="small"
                  link
                  type="danger"
                  :data-testid="`sub-remove-${group.fieldName}-${index}`"
                  @click="group.rows.splice(index, 1)"
                >
                  删除
                </el-button>
              </div>
              <el-input
                v-if="isOptionSubType(row.type)"
                v-model="row.optionsText"
                size="small"
                placeholder="选项（显示:值，逗号分隔）"
                :data-testid="`sub-options-${group.fieldName}-${index}`"
              />
            </div>
            <el-button size="small" :data-testid="`sub-add-${group.fieldName}`" @click="addSubfieldRow(group)">
              添加子字段
            </el-button>
            <div v-if="group.nested" class="subform-nested" :data-testid="`nested-sub-${group.fieldName}`">
              <div class="evolution-field">
                <span class="evolution-label">嵌套子表列</span>
                <code class="evolution-name">{{ group.fieldName }}.nestedRows</code>
              </div>
              <div
                v-for="(row, index) in group.nestedRows"
                :key="index"
                class="subform-row"
                :data-testid="`nested-sub-row-${group.fieldName}-${index}`"
              >
                <el-input
                  v-model="row.label"
                  size="small"
                  placeholder="嵌套列标签"
                  :data-testid="`nested-sub-label-${group.fieldName}-${index}`"
                />
                <el-input
                  v-model="row.name"
                  size="small"
                  placeholder="嵌套列名（小写字母开头）"
                  :data-testid="`nested-sub-name-${group.fieldName}-${index}`"
                />
                <el-select
                  v-model="row.type"
                  size="small"
                  class="subform-type"
                  :data-testid="`nested-sub-type-${group.fieldName}-${index}`"
                >
                  <el-option
                    v-for="option in SUBFORM_FIELD_TYPE_OPTIONS"
                    :key="option.value"
                    :label="option.label"
                    :value="option.value"
                  />
                </el-select>
                <div class="subform-row-tail">
                  <el-switch
                    v-model="row.required"
                    size="small"
                    active-text="必填"
                    :data-testid="`nested-sub-required-${group.fieldName}-${index}`"
                  />
                  <el-button
                    size="small"
                    link
                    type="danger"
                    :data-testid="`nested-sub-remove-${group.fieldName}-${index}`"
                    @click="group.nestedRows.splice(index, 1)"
                  >
                    删除
                  </el-button>
                </div>
                <el-input
                  v-if="isOptionSubType(row.type)"
                  v-model="row.optionsText"
                  size="small"
                  placeholder="选项（显示:值，逗号分隔）"
                  :data-testid="`nested-sub-options-${group.fieldName}-${index}`"
                />
              </div>
              <el-button
                size="small"
                :data-testid="`nested-sub-add-${group.fieldName}`"
                @click="addNestedSubfieldRow(group)"
              >
                添加嵌套列
              </el-button>
            </div>
          </div>
        </section>

        <section class="designer-carry" data-testid="designer-carry-over">
          <div class="evolution-title">带出字段</div>
          <p class="evolution-tip">
            弹窗选择器选中后把所选数据的其它字段写入目标字段（隐藏域或普通字段；多选以英文逗号分隔）。点击「同步组件列表」读取最新字段。
          </p>
          <p v-if="carryGroups.length === 0" class="events-empty" data-testid="designer-carry-empty">
            拖入弹窗选择器后点击「同步组件列表」，可配置「源字段 → 目标字段」映射行。
          </p>
          <div
            v-for="group in carryGroups"
            :key="group.fieldName"
            class="evolution-row"
            :data-testid="`carry-group-${group.fieldName}`"
          >
            <div class="evolution-field">
              <span class="evolution-label">{{ group.label }}</span>
              <code class="evolution-name">{{ group.fieldName }}</code>
            </div>
            <div
              v-for="(row, index) in group.rows"
              :key="index"
              class="carry-row"
              :data-testid="`carry-row-${group.fieldName}-${index}`"
            >
              <el-select
                v-model="row.source"
                size="small"
                class="carry-select"
                :data-testid="`carry-source-${group.fieldName}-${index}`"
              >
                <el-option
                  v-for="option in carrySourceOptions(group.pickerType)"
                  :key="option.value"
                  :label="option.label"
                  :value="option.value"
                />
              </el-select>
              <span class="carry-arrow">→</span>
              <el-select
                v-model="row.target"
                size="small"
                class="carry-select"
                placeholder="目标字段"
                :data-testid="`carry-target-${group.fieldName}-${index}`"
              >
                <el-option
                  v-for="option in carryTargetEntries"
                  :key="option.name"
                  :label="`${option.label}（${option.name}）`"
                  :value="option.name"
                />
              </el-select>
              <el-button
                size="small"
                link
                type="danger"
                :data-testid="`carry-remove-${group.fieldName}-${index}`"
                @click="group.rows.splice(index, 1)"
              >
                删除
              </el-button>
            </div>
            <el-button size="small" :data-testid="`carry-add-${group.fieldName}`" @click="addCarryRow(group)">
              添加带出字段
            </el-button>
          </div>
        </section>

        <section v-if="isEdit" class="designer-evolution" data-testid="designer-evolution">
          <div class="evolution-title">字段演进</div>
          <p class="evolution-tip">已保存字段可修改类型或隐藏/停用；不删除列与历史数据，新增字段请直接拖入左侧组件。</p>
          <div
            v-for="row in evolutionRows"
            :key="row.name"
            class="evolution-row"
            :data-testid="`evolution-row-${row.name}`"
          >
            <div class="evolution-field">
              <span class="evolution-label">{{ row.label }}</span>
              <code class="evolution-name">{{ row.name }}</code>
            </div>
            <el-select
              v-model="row.type"
              size="small"
              class="evolution-type"
              :data-testid="`evolution-type-${row.name}`"
            >
              <el-option
                v-for="option in typeOptions"
                :key="option.value"
                :label="option.label"
                :value="option.value"
              />
            </el-select>
            <el-switch
              v-model="row.hidden"
              size="small"
              active-text="隐藏/停用"
              class="evolution-hidden"
              :data-testid="`evolution-hidden-${row.name}`"
            />
          </div>
        </section>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.config-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
  margin-bottom: 6px;
}

.config-control-row {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin-top: 6px;
}

.config-logic-select {
  width: 72px;
  flex: none;
}

.config-select {
  width: 180px;
}

.config-inline {
  display: flex;
  align-items: center;
  gap: 8px;
}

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

.designer-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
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

.settings-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.settings-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 8px 0;
  border-bottom: 1px solid var(--lc-border);
}

.settings-label {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 13px;
  color: var(--lc-text);
}

.settings-label small {
  font-size: 12px;
  line-height: 1.5;
  color: var(--lc-text-muted);
}

.settings-flows,
.settings-buttons {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--lc-border);
}

.settings-button-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 0;
  border-bottom: 1px dashed var(--lc-border);
}

.settings-button-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.settings-button-name {
  font-size: 12px;
  font-weight: 500;
  color: var(--lc-text-2);
}

.settings-button-actions {
  display: flex;
  align-items: center;
  gap: 2px;
}

.settings-button-fields {
  display: flex;
  align-items: center;
  gap: 6px;
}

.settings-button-add {
  width: 240px;
}

.settings-subtitle {
  font-size: 13px;
  font-weight: 600;
  color: var(--lc-text);
}

.settings-hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--lc-text-muted);
}

.settings-error {
  margin: 0;
  font-size: 12px;
  color: var(--lc-danger);
}

.settings-flow-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.settings-flow-owner {
  font-size: 12px;
  color: var(--lc-text-muted);
}

.settings-actions {
  display: flex;
  gap: 8px;
}

.designer-body {
  flex: 1;
  min-height: 0;
  display: flex;
  gap: 8px;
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

.designer-side {
  flex: none;
  width: 250px;
  overflow: auto;
  padding: 10px 10px 12px;
  box-sizing: border-box;
  border-radius: var(--lc-radius-lg);
  background: var(--lc-surface);
  border: 1px solid var(--lc-border);
}

.designer-events {
  min-width: 0;
}

.events-toolbar {
  margin: 4px 0 6px;
}

.events-empty {
  margin: 4px 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--lc-text-muted);
}

.designer-evolution,
.designer-carry,
.subform-nested {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px dashed var(--lc-border);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.designer-subform {
  margin-top: 12px;
  padding-top: 8px;
  border-top: 1px solid var(--lc-border);
}

.subform-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 0 4px;
  border-top: 1px dashed var(--lc-border);
}

.subform-type {
  width: 100%;
}

.subform-row-tail {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.carry-row {
  display: flex;
  align-items: center;
  gap: 4px;
}

.carry-select {
  flex: 1;
  min-width: 0;
}

.carry-arrow {
  flex: none;
  font-size: 12px;
  color: var(--lc-text-muted);
}

.evolution-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--lc-text);
}

.evolution-tip {
  margin: 4px 0 6px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--lc-text-muted);
}

.evolution-row {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 0 6px;
  border-top: 1px solid var(--lc-border);
}

.evolution-field {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
}

.evolution-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--lc-text-2);
}

.evolution-name {
  font-size: 11px;
  color: var(--lc-text-muted);
}

.evolution-type {
  width: 100%;
}

.evolution-hidden {
  align-self: flex-start;
}

.designer-canvas :deep(._fc-designer) {
  min-height: 480px;
}
</style>
